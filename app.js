const STORAGE_KEY = "tinytales-drafts-v1";
const pages = ["home", "drafts", "report"];
const dialog = document.querySelector("#draft-dialog");
const form = document.querySelector("#draft-form");
const toast = document.querySelector("#toast");
let toastTimer;
let deferredInstallPrompt;

function readDrafts() {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
    return Array.isArray(stored) ? stored : [];
  } catch (error) {
    console.error("Could not read saved drafts:", error);
    showToast("Saved ideas could not be loaded.");
    return [];
  }
}

let drafts = readDrafts();

function saveDrafts(nextDrafts) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(nextDrafts));
    drafts = nextDrafts;
    render();
    return true;
  } catch (error) {
    console.error("Could not save drafts:", error);
    showToast("Could not save. Check available device storage.");
    return false;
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
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(new Date(value));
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
    const remaining = drafts.filter((draft) => draft.id !== remove.dataset.delete);
    if (saveDrafts(remaining)) showToast("Draft deleted.");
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
navigate(location.hash.slice(1) || "home");
