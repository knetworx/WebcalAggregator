# Privacy Policy – Webcal Aggregator for Google Calendar

_Last updated: 2026-12-02_

Webcal Aggregator for Google Calendar ("the extension") is an open-source Chrome extension that lets you combine several calendar subscriptions into one feed hosted on **a server you run yourself**. This policy explains what the extension does with data.

## Summary

- The extension has **no developer-operated backend**. I (the developer) do not receive, collect, or have access to any of your data.
- There is **no analytics, telemetry, advertising, or tracking** of any kind.
- Your data is never sold or shared with third parties.

## Data the extension handles

| Data | Where it is stored | Purpose |
| --- | --- | --- |
| Server URL and API key that you enter in the extension settings | Chrome extension storage (`chrome.storage.sync`), which Chrome may sync across your own signed-in Chrome browsers | To connect to your own aggregator server and authenticate your requests |
| The name and feed URL of an aggregate you just created (temporary) | Chrome extension storage (`chrome.storage.local`), removed as soon as it has been used | To pre-fill Google Calendar's "Add calendar from URL" form |
| Aggregate definitions (names, the calendar subscription URLs you add, and per-subscription title prefixes) | **Your own server**, not the extension | To build the combined calendar feed |

## Where data is sent

The extension communicates only with:

1. **The server URL you configure.** Your API key and aggregate definitions are sent to that server, and only to that server. Whoever operates that server (normally you) is responsible for it. The extension asks for permission to contact that host when you first save your settings.
2. **`calendar.google.com`**, where the extension runs a content script to add its menu entries and to pre-fill the "Add calendar from URL" form. The extension does not read your calendar events, and it does not send anything from Google Calendar's pages anywhere.

No other network requests are made.

## Permissions

- **`storage`**: save your server URL and API key.
- **Optional host permissions** (`http://*/*`, `https://*/*`): your server's address is not known in advance, so the extension requests access to that single host at runtime, after you enter it.
- **Content script on `https://calendar.google.com/calendar/*`**: add the Aggregate calendar UI to Google Calendar settings.

## Data retention and deletion

The extension keeps its settings until you change them or remove the extension. Uninstalling the extension deletes its stored data. Data on your server remains under your control, and you can delete it by using the extension or by managing the server directly.

## Remote code

The extension does not load or execute remotely hosted code.

## Children

The extension is not directed at children and does not knowingly collect information from anyone.

## Changes

If this policy changes, the updated version will be published at this location with a new "Last updated" date.

## Contact

Questions or concerns: please open an issue at <https://github.com/knetworx/WebcalAggregator/issues>.
