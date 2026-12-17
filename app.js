const STORAGE_KEY = "tinytales-drafts-v1";
const pages = ["home", "drafts", "report"];
const dialog = document.querySelector("#draft-dialog");
const form = document.querySelector("#draft-form");
const toast = document.querySelector("#toast");
const accountDialog = document.querySelector("#account-dialog");
const CLOUD_CONFIG_KEY = "tinytales-cloud-config-v1";
const AUTH_SESSION_KEY = "tinytales-auth-session-v1";
const TOMBSTONES_KEY = "tinytales-deleted-drafts-v1";
const initialHash = location.hash;
const hasAuthCallback = new URLSearchParams(initialHash.slice(1)).has("access_token");
let toastTimer;
let deferredInstallPrompt;
let cloudConfig = readJSON(CLOUD_CONFIG_KEY, {});
let authSession = readJSON(AUTH_SESSION_KEY, null);
let syncTimer;
let isSyncing = false;
let syncAgain = false;

function readDrafts() {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
    if (!Array.isArray(stored)) throw new Error("Saved draft data is not a list.");
    const valid = stored.filter(isValidDraft);
    if (valid.length !== stored.length) showToast("Some invalid saved drafts were skipped.");
    return valid;
  } catch (error) {
    console.error("Could not read saved drafts:", error);
    showToast("Saved ideas could not be loaded.");
    return [];
  }
}

let drafts = readDrafts();

function isValidDraft(draft) {
  return Boolean(
    draft && typeof draft === "object" &&
    typeof draft.id === "string" && draft.id.length > 0 && draft.id.length <= 128 &&
    ["fact", "cartoon"].includes(draft.type) &&
    typeof draft.topic === "string" && draft.topic.length > 0 && draft.topic.length <= 100 &&
    typeof draft.age === "string" &&
    typeof draft.createdAt === "string" && !Number.isNaN(new Date(draft.createdAt).valueOf()) &&
    ["review", "approved"].includes(draft.status) &&
    (draft.approvedAt == null || (typeof draft.approvedAt === "string" && !Number.isNaN(new Date(draft.approvedAt).valueOf()))) &&
    ["claim", "source", "story"].every((key) => typeof draft[key] === "string")
  );
}

function readJSON(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key) || "null") ?? fallback;
  } catch (error) {
    console.error(`Could not read ${key}:`, error);
    return fallback;
  }
}

function saveDrafts(nextDrafts) {
  try {
    const now = new Date().toISOString();
    drafts = nextDrafts.map((draft) => ({ ...draft, sync_updated_at: now }));
    localStorage.setItem(STORAGE_KEY, JSON.stringify(drafts));
    render();
    scheduleDraftSync();
    return true;
  } catch (error) {
    console.error("Could not save drafts:", error);
    showToast("Could not save. Check available device storage.");
    return false;
  }
}

function setSyncStatus(text, connected = false) {
  const status = document.querySelector("#sync-status");
  status.innerHTML = `<i></i> ${escapeHTML(text)}`;
  status.classList.toggle("connected", connected);
}

function showAccountState() {
  document.querySelector("#supabase-url").value = cloudConfig.url || "";
  document.querySelector("#supabase-anon-key").value = cloudConfig.anonKey || "";
  document.querySelector("#account-email").value = authSession?.email || "";
  document.querySelector("#account-session").textContent = authSession?.email
    ? `Signed in as ${authSession.email}. Drafts sync to your private Supabase workspace.`
    : "Drafts stay on this device until you connect an account.";
  document.querySelector("#profile-name").textContent = authSession?.email || "Parent workspace";
  document.querySelector("#profile-sync").textContent = authSession ? "Private account sync" : "Private on this device";
  document.querySelector("#send-magic-link").hidden = Boolean(authSession);
  document.querySelector("#sign-out").hidden = !authSession;
  document.querySelector("#account-button").textContent = authSession ? "Account connected" : "Connect account";
  setSyncStatus(authSession ? "Account sync connected" : "Saved on this device", Boolean(authSession));
}

function getCloudConfigFromForm() {
  const url = document.querySelector("#supabase-url").value.trim().replace(/\/+$/, "");
  const anonKey = document.querySelector("#supabase-anon-key").value.trim();
  if (!/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(url) && !/^http:\/\/localhost(?::\d+)?$/i.test(url)) {
    throw new Error("Enter your Supabase project URL (https://…supabase.co).");
  }
  if (anonKey.length < 20) throw new Error("Enter the Supabase public anon key, not a service-role key.");
  if (anonKey.startsWith("sb_secret_")) throw new Error("A service-role secret is not safe in the browser. Use the public anon/publishable key.");
  const jwtPayload = anonKey.split(".")[1];
  if (jwtPayload) {
    let role;
    try {
      role = JSON.parse(atob(jwtPayload.replace(/-/g, "+").replace(/_/g, "/"))).role;
    } catch {}
    if (role === "service_role") throw new Error("A service-role key is not safe in the browser. Use the public anon/publishable key.");
  }
  return { url, anonKey };
}

function persistSession(session) {
  authSession = session;
  localStorage.setItem(AUTH_SESSION_KEY, JSON.stringify(session));
  showAccountState();
}

async function authRequest(path, body) {
  if (!cloudConfig.url || !cloudConfig.anonKey) throw new Error("Save your Supabase project URL and public anon key first.");
  const response = await fetch(`${cloudConfig.url}/auth/v1/${path}`, {
    method: "POST",
    headers: { apikey: cloudConfig.anonKey, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.msg || result.message || result.error_description || "Supabase sign-in failed.");
  return result;
}

async function accessToken() {
  if (!authSession?.access_token) throw new Error("Sign in to sync your account.");
  if (authSession.expires_at * 1000 > Date.now() + 60_000) return authSession.access_token;
  const refreshed = await authRequest("token?grant_type=refresh_token", { refresh_token: authSession.refresh_token });
  persistSession({
    ...refreshed,
    email: authSession.email,
    expires_at: Math.floor(Date.now() / 1000) + refreshed.expires_in,
  });
  return refreshed.access_token;
}

async function cloudRequest(table, { method = "GET", query = "", body, prefer } = {}) {
  const token = await accessToken();
  const response = await fetch(`${cloudConfig.url}/rest/v1/${table}${query ? `?${query}` : ""}`, {
    method,
    headers: {
      apikey: cloudConfig.anonKey,
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      ...(prefer ? { Prefer: prefer } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const responseBody = await response.json().catch(() => null);
  if (!response.ok) throw new Error(responseBody?.message || responseBody?.hint || `Supabase ${table} request failed (${response.status}).`);
  return responseBody;
}

function scheduleDraftSync() {
  if (!authSession) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => syncDrafts().catch((error) => {
    console.error("Draft sync failed:", error);
    setSyncStatus("Sync failed — check account settings");
    showToast(`Sync failed: ${error.message}`);
  }), 350);
}

async function syncDrafts() {
  if (!authSession) return;
  if (isSyncing) {
    syncAgain = true;
    return;
  }
  isSyncing = true;
  setSyncStatus("Syncing drafts…");
  try {
    const remoteRows = await cloudRequest("drafts", { query: "select=draft_id,payload,updated_at" }) || [];
    const tombstones = new Set(readJSON(TOMBSTONES_KEY, []));
    const localById = new Map(drafts.map((draft) => [draft.id, draft]));
    for (const row of remoteRows) {
      if (tombstones.has(row.draft_id)) continue;
      if (!isValidDraft(row.payload) || row.payload.id !== row.draft_id) {
        throw new Error("A cloud draft has invalid data. It was not imported.");
      }
      const local = localById.get(row.draft_id);
      if (!local || (row.updated_at && row.updated_at > (local.sync_updated_at || local.createdAt))) {
        localById.set(row.draft_id, { ...row.payload, sync_updated_at: row.updated_at });
      }
    }
    if (tombstones.size) {
      for (const draftId of tombstones) {
        await cloudRequest("drafts", { method: "DELETE", query: `draft_id=eq.${encodeURIComponent(draftId)}` });
      }
      localStorage.setItem(TOMBSTONES_KEY, "[]");
    }
    const merged = [...localById.values()];
    drafts = merged;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(drafts));
    render();
    if (drafts.length) {
      const now = new Date().toISOString();
      const rows = drafts.map((draft) => ({
        draft_id: draft.id,
        payload: draft,
        updated_at: draft.sync_updated_at || now,
      }));
      await cloudRequest("drafts", {
        method: "POST",
        query: "on_conflict=user_id,draft_id",
        body: rows,
        prefer: "resolution=merge-duplicates,return=minimal",
      });
    }
    setSyncStatus("Account sync connected", true);
  } finally {
    isSyncing = false;
    if (syncAgain) {
      syncAgain = false;
      scheduleDraftSync();
    }
  }
}

async function consumeAuthCallback(hash = initialHash) {
  const fragment = new URLSearchParams(hash.slice(1));
  const access = fragment.get("access_token");
  const refresh = fragment.get("refresh_token");
  if (!access || !refresh) return;
  const email = document.querySelector("#account-email").value || "";
  persistSession({
    access_token: access,
    refresh_token: refresh,
    token_type: fragment.get("token_type") || "bearer",
    expires_at: Math.floor(Date.now() / 1000) + Number(fragment.get("expires_in") || 3600),
    email,
  });
  const userResponse = await fetch(`${cloudConfig.url}/auth/v1/user`, {
    headers: { apikey: cloudConfig.anonKey, Authorization: `Bearer ${access}` },
  });
  if (!userResponse.ok) throw new Error("The sign-in link could not be verified.");
  const user = await userResponse.json();
  persistSession({ ...authSession, email: user.email || email });
  history.replaceState(null, "", `${location.pathname}${location.search}#home`);
  await syncDrafts();
  await loadChannelReport();
}

function displayMetric(value, digits = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? new Intl.NumberFormat(undefined, { maximumFractionDigits: digits }).format(number) : "0";
}

async function loadChannelReport() {
  const note = document.querySelector("#channel-report-note");
  const metricsBox = document.querySelector("#channel-metrics");
  if (!authSession) {
    note.textContent = "Connect your account and complete the secure setup to view channel analytics here.";
    metricsBox.replaceChildren();
    return;
  }
  try {
    const reports = await cloudRequest("weekly_reports", {
      query: "select=week_start,week_end,report_data,updated_at&order=week_start.desc&limit=1",
    });
    const jobs = await cloudRequest("shorts_jobs", {
      query: "select=job_date,status,youtube_video_id&status=eq.published&order=job_date.desc&limit=1",
    });
    if (!reports?.length) {
      note.textContent = jobs?.length
        ? `Latest published video: ${jobs[0].youtube_video_id}. Channel report appears after the weekly workflow runs.`
        : "No channel report yet. The weekly workflow saves one after it runs successfully.";
      metricsBox.replaceChildren();
      return;
    }
    const latest = reports[0];
    const report = latest.report_data || {};
    const headers = (report.columnHeaders || []).map((column) => column.name);
    const rows = report.rows || [];
    const total = (name) => {
      const index = headers.indexOf(name);
      if (index < 0) return 0;
      return rows.reduce((sum, row) => sum + Number(row[index] || 0), 0);
    };
    note.textContent = `YouTube Analytics · ${friendlyDate(latest.week_start)} – ${friendlyDate(latest.week_end)}${jobs?.length ? ` · Latest Short: ${jobs[0].youtube_video_id}` : ""}`;
    const values = [
      ["Views", total("views")],
      ["Watch minutes", total("estimatedMinutesWatched")],
      ["Subscribers gained", total("subscribersGained")],
      ["Likes", total("likes")],
    ];
    metricsBox.innerHTML = values.map(([label, value]) => `<div class="channel-metric"><span>${label}</span><strong>${displayMetric(value)}</strong></div>`).join("");
  } catch (error) {
    console.error("Could not load YouTube report:", error);
    note.textContent = `Channel report unavailable: ${error.message}`;
    metricsBox.replaceChildren();
  }
}

function showToast(message) {
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 2600);
}

function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

function friendlyDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.valueOf())
    ? "Unknown date"
    : new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(date);
}

function draftCard(draft) {
  const isFact = draft.type === "fact";
  const status = draft.status === "approved" ? "Parent approved" : "Needs review";
  const searchText = `${draft.topic} ${draft.type} ${draft.age}`.toLowerCase();
  return `<article class="draft-card" data-search="${escapeHTML(searchText)}">
    <div class="draft-type-icon" aria-hidden="true">${isFact ? "✧" : "☁"}</div>
    <div class="draft-info"><h3>${escapeHTML(draft.topic)}</h3><p>${isFact ? "Curious fact" : "Cartoon story"} · ${escapeHTML(draft.age)} · ${friendlyDate(draft.createdAt)}</p></div>
    <div class="draft-meta"><span class="status-pill ${draft.status === "approved" ? "approved" : ""}">${status}</span>
    <div class="draft-actions">${draft.status !== "approved" ? `<button class="small-action" data-approve="${escapeHTML(draft.id)}" disabled>Mark reviewed</button>` : ""}<button class="small-action danger" data-delete="${escapeHTML(draft.id)}" aria-label="Delete ${escapeHTML(draft.topic)}">Delete</button></div></div>
    <details class="draft-details"><summary>Review story and source before approving</summary><div class="draft-review-copy"><p><strong>${isFact ? "Fact to verify" : "Story idea"}:</strong> ${escapeHTML(isFact ? draft.claim : draft.story)}</p>${isFact ? `<p><strong>Trusted source to check:</strong> ${escapeHTML(draft.source)}</p>` : ""}</div></details>
  </article>`;
}

function renderList(element, items, emptyTitle, emptyText) {
  element.innerHTML = items.length
    ? items.map(draftCard).join("")
    : `<div class="empty-state"><strong>${emptyTitle}</strong>${emptyText}</div>`;
}

function renderReport() {
  const now = new Date();
  const weekAgo = new Date(now);
  weekAgo.setDate(now.getDate() - 6);
  weekAgo.setHours(0, 0, 0, 0);
  const createdThisWeek = drafts.filter((draft) => new Date(draft.createdAt) >= weekAgo);
  const approvedThisWeek = drafts.filter((draft) => draft.approvedAt && new Date(draft.approvedAt) >= weekAgo);
  document.querySelector("#report-created").textContent = createdThisWeek.length;
  document.querySelector("#report-review").textContent = drafts.filter((draft) => draft.status !== "approved").length;
  document.querySelector("#report-approved").textContent = approvedThisWeek.length;
  document.querySelector("#report-dates").textContent = `${friendlyDate(weekAgo)} – ${friendlyDate(now)} · Based on this device's saved drafts`;

  const days = [];
  for (let offset = 6; offset >= 0; offset--) {
    const day = new Date(now);
    day.setDate(now.getDate() - offset);
    const count = drafts.filter((draft) => {
      const created = new Date(draft.createdAt);
      return created.getFullYear() === day.getFullYear() && created.getMonth() === day.getMonth() && created.getDate() === day.getDate();
    }).length;
    days.push({ label: new Intl.DateTimeFormat(undefined, { weekday: "short" }).format(day), count, isToday: offset === 0 });
  }
  const max = Math.max(1, ...days.map((day) => day.count));
  document.querySelector("#week-chart").innerHTML = days.map((day) => `
    <div class="chart-day ${day.isToday ? "today" : ""}" title="${day.count} ${day.count === 1 ? "idea" : "ideas"}">
      <div class="chart-bar-wrap"><div class="chart-bar" style="height:${Math.max(5, day.count / max * 75)}px"></div></div>
      <span>${day.label}</span>
    </div>`).join("");
}

function render() {
  const pending = drafts.filter((draft) => draft.status !== "approved").length;
  document.querySelector("#stat-ideas").textContent = drafts.length;
  document.querySelector("#stat-review").textContent = pending;
  document.querySelector("#stat-approved").textContent = drafts.length - pending;
  document.querySelector("#nav-draft-count").textContent = drafts.length;
  renderList(document.querySelector("#recent-list"), drafts.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 3), "Your storybook is waiting.", "Create your first idea and it will appear here.");
  applyDraftFilters();
  renderReport();
}

function applyDraftFilters() {
  const query = document.querySelector("#search-input").value.trim().toLowerCase();
  const filter = document.querySelector("#filter-select").value;
  const results = drafts.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt)).filter((draft) => {
    const matchesQuery = `${draft.topic} ${draft.type} ${draft.age}`.toLowerCase().includes(query);
    const matchesFilter = filter === "all" || (filter === "review" && draft.status !== "approved") || (filter === "approved" && draft.status === "approved");
    return matchesQuery && matchesFilter;
  });
  renderList(document.querySelector("#all-drafts"), results, "No ideas found.", "Try another search or start a fresh draft.");
}

function navigate(page) {
  if (!pages.includes(page)) page = "home";
  document.querySelectorAll(".page").forEach((section) => section.classList.toggle("active", section.id === `page-${page}`));
  document.querySelectorAll(".nav-link").forEach((link) => link.classList.toggle("active", link.dataset.page === page));
  document.querySelector(".sidebar").classList.remove("open");
  if (location.hash !== `#${page}`) history.replaceState(null, "", `#${page}`);
  window.scrollTo(0, 0);
}

function openDraftDialog() {
  form.reset();
  updateDraftType();
  dialog.showModal();
  document.querySelector("#topic-input").focus();
}

function updateDraftType() {
  const isFact = document.querySelector("#idea-type").value === "fact";
  document.querySelector("#claim-field").hidden = !isFact;
  document.querySelector("#source-field").hidden = !isFact;
  document.querySelector("#story-field").hidden = isFact;
  document.querySelector("#claim-input").required = isFact;
  document.querySelector("#source-input").required = isFact;
  document.querySelector("#story-input").required = !isFact;
}

document.addEventListener("click", (event) => {
  const create = event.target.closest("[data-create]");
  if (create) openDraftDialog();

  const pageLink = event.target.closest("[data-page], [data-page-link]");
  if (pageLink) {
    event.preventDefault();
    navigate(pageLink.dataset.page || pageLink.dataset.pageLink);
  }

  const approve = event.target.closest("[data-approve]");
  if (approve) {
    const updated = drafts.map((draft) => draft.id === approve.dataset.approve ? { ...draft, status: "approved", approvedAt: new Date().toISOString() } : draft);
    if (saveDrafts(updated)) showToast("Marked as parent reviewed on this device.");
  }

  const remove = event.target.closest("[data-delete]");
  if (remove) {
    const tombstones = new Set(readJSON(TOMBSTONES_KEY, []));
    tombstones.add(remove.dataset.delete);
    localStorage.setItem(TOMBSTONES_KEY, JSON.stringify([...tombstones]));
    const remaining = drafts.filter((draft) => draft.id !== remove.dataset.delete);
    if (saveDrafts(remaining)) {
      showToast("Draft deleted.");
    } else {
      tombstones.delete(remove.dataset.delete);
      localStorage.setItem(TOMBSTONES_KEY, JSON.stringify([...tombstones]));
    }
  }
});

document.addEventListener("toggle", (event) => {
  if (!(event.target instanceof HTMLDetailsElement) || !event.target.matches(".draft-details")) return;
  const reviewButton = event.target.closest(".draft-card")?.querySelector("[data-approve]");
  if (reviewButton) reviewButton.disabled = !event.target.open;
}, true);

document.querySelector("#idea-type").addEventListener("change", updateDraftType);
document.querySelector("#search-input").addEventListener("input", applyDraftFilters);
document.querySelector("#filter-select").addEventListener("change", applyDraftFilters);
document.querySelector("#close-dialog").addEventListener("click", () => dialog.close());
document.querySelector("#cancel-dialog").addEventListener("click", () => dialog.close());
document.querySelector("#mobile-menu").addEventListener("click", () => document.querySelector(".sidebar").classList.toggle("open"));
document.querySelector("#account-button").addEventListener("click", () => {
  showAccountState();
  accountDialog.showModal();
});
document.querySelector("#close-account").addEventListener("click", () => accountDialog.close());
document.querySelector("#save-account-config").addEventListener("click", () => {
  try {
    cloudConfig = getCloudConfigFromForm();
    localStorage.setItem(CLOUD_CONFIG_KEY, JSON.stringify(cloudConfig));
    showToast("Supabase project settings saved on this device.");
  } catch (error) {
    showToast(error.message);
  }
});
document.querySelector("#send-magic-link").addEventListener("click", async () => {
  try {
    cloudConfig = getCloudConfigFromForm();
    localStorage.setItem(CLOUD_CONFIG_KEY, JSON.stringify(cloudConfig));
    const email = document.querySelector("#account-email").value.trim();
    if (!email) throw new Error("Enter your email address first.");
    await authRequest(`otp?redirect_to=${encodeURIComponent(`${location.origin}${location.pathname}`)}`, { email, create_user: true });
    document.querySelector("#account-session").textContent = "Check your email for the Supabase sign-in link.";
    showToast("Sign-in link sent. Open it on this device to sync drafts.");
  } catch (error) {
    showToast(error.message);
  }
});
document.querySelector("#sign-out").addEventListener("click", () => {
  authSession = null;
  localStorage.removeItem(AUTH_SESSION_KEY);
  showAccountState();
  accountDialog.close();
  showToast("Signed out. This device's saved drafts remain here.");
});
document.querySelector("#refresh-report").addEventListener("click", () => loadChannelReport());
form.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!document.querySelector("#privacy-check").checked) {
    showToast("Please confirm the privacy check before saving.");
    document.querySelector("#privacy-check").focus();
    return;
  }
  const type = document.querySelector("#idea-type").value;
  const draft = {
    id: crypto.randomUUID(),
    type,
    topic: document.querySelector("#topic-input").value.trim(),
    age: document.querySelector("#age-range").value,
    claim: type === "fact" ? document.querySelector("#claim-input").value.trim() : "",
    source: type === "fact" ? document.querySelector("#source-input").value.trim() : "",
    story: type === "cartoon" ? document.querySelector("#story-input").value.trim() : "",
    status: "review",
    createdAt: new Date().toISOString(),
    approvedAt: null,
  };
  if (!saveDrafts([draft, ...drafts])) return;
  dialog.close();
  navigate("drafts");
  showToast("Draft saved. A parent review is still needed.");
});

document.querySelector("#today-label").textContent = new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric" }).format(new Date()).toUpperCase();
window.addEventListener("hashchange", () => navigate(location.hash.slice(1)));
window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  deferredInstallPrompt = event;
  document.querySelector("#install-button").hidden = false;
});
document.querySelector("#install-button").addEventListener("click", async () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  await deferredInstallPrompt.userChoice;
  deferredInstallPrompt = null;
  document.querySelector("#install-button").hidden = true;
});

if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
  window.addEventListener("load", () => navigator.serviceWorker.register("./sw.js").catch((error) => console.error("Service worker registration failed:", error)));
}

render();
navigate(hasAuthCallback ? "home" : initialHash.slice(1) || "home");
showAccountState();
consumeAuthCallback(initialHash).catch((error) => {
  console.error("Could not complete account sign-in:", error);
  showToast(`Account sync failed: ${error.message}`);
});
if (authSession && !hasAuthCallback) {
  syncDrafts().catch((error) => {
    console.error("Could not sync saved drafts:", error);
    setSyncStatus("Sync failed — check account settings");
  });
  loadChannelReport();
}
