#!/usr/bin/env python3
"""Obtain a YouTube OAuth refresh token locally without saving credentials."""

import base64
import getpass
import hashlib
import secrets
import sys
import urllib.parse
import webbrowser
from http.server import BaseHTTPRequestHandler, HTTPServer

import requests

SCOPES = (
    "https://www.googleapis.com/auth/youtube.upload",
    "https://www.googleapis.com/auth/youtube.readonly",
    "https://www.googleapis.com/auth/yt-analytics.readonly",
)


class OAuthCallback(BaseHTTPRequestHandler):
    state = ""
    result: dict[str, str] = {}

    def log_message(self, _format, *_args):
        return

    def do_GET(self):
        query = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        if urllib.parse.urlparse(self.path).path != "/oauth2callback":
            self.send_error(404)
            return
        if query.get("state", [""])[0] != self.state:
            self.result = {"error": "OAuth state validation failed."}
        elif query.get("error"):
            self.result = {"error": query["error"][0]}
        else:
            self.result = {"code": query.get("code", [""])[0]}
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(
            b"<!doctype html><title>Authorization complete</title>"
            b"<p>Authorization received. You can close this tab and return to the terminal.</p>"
        )


def main() -> int:
    client_id = input("Google OAuth Desktop client ID: ").strip()
    client_secret = getpass.getpass("Google OAuth client secret: ").strip()
    if not client_id or not client_secret:
        print("Client ID and client secret are required.", file=sys.stderr)
        return 1

    verifier = secrets.token_urlsafe(64)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    state = secrets.token_urlsafe(32)
    server = HTTPServer(("127.0.0.1", 0), OAuthCallback)
    server.timeout = 300
    redirect_uri = f"http://127.0.0.1:{server.server_port}/oauth2callback"
    OAuthCallback.state = state
    OAuthCallback.result = {}
    params = {
        "client_id": client_id,
        "redirect_uri": redirect_uri,
        "response_type": "code",
        "scope": " ".join(SCOPES),
        "access_type": "offline",
        "prompt": "consent",
        "state": state,
        "code_challenge": challenge,
        "code_challenge_method": "S256",
    }
    authorization_url = "https://accounts.google.com/o/oauth2/v2/auth?" + urllib.parse.urlencode(params)
    print("Opening Google sign-in in your browser. Credentials stay in this local process.")
    if not webbrowser.open(authorization_url):
        print(f"Open this URL in your browser:\n{authorization_url}")
    try:
        server.handle_request()
    finally:
        server.server_close()
    result = OAuthCallback.result
    if result.get("error") or not result.get("code"):
        print(f"Authorization did not complete: {result.get('error', 'no code received')}", file=sys.stderr)
        return 1
    try:
        response = requests.post(
            "https://oauth2.googleapis.com/token",
            data={
                "client_id": client_id,
                "client_secret": client_secret,
                "code": result["code"],
                "code_verifier": verifier,
                "grant_type": "authorization_code",
                "redirect_uri": redirect_uri,
            },
            timeout=30,
        )
        response.raise_for_status()
        refresh_token = response.json().get("refresh_token")
    except requests.RequestException as exc:
        print(f"Google token exchange failed: {exc}", file=sys.stderr)
        return 1
    if not refresh_token:
        print("Google did not return a refresh token. Revoke this app's access and try again.", file=sys.stderr)
        return 1
    print("\nCopy this token directly into the GitHub Actions secret YOUTUBE_REFRESH_TOKEN.")
    print("Do not paste it in chat or commit it to the repository.\n")
    print(refresh_token)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
