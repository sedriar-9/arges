# Permissions

ARGES asks for the fewest Chrome permissions each phase needs. Permissions are
added in the phase that uses them, and host access is always *optional*: the
user grants it per site, at the moment it is needed.

## Phase 0 (current)

| Permission | Why |
|---|---|
| `storage` | `chrome.storage.session` holds the unlocked vault key in memory (never on disk) so every ARGES page shares one unlock. `chrome.storage.local` holds non-sensitive preferences such as the theme. |
| `sidePanel` | The side panel UI (§2.2). |
| `alarms` | A once-a-minute check that locks the vault after the idle timeout. |

Not requested: host permissions, `<all_urls>`, `tabs`, `scripting`, `activeTab`,
`notifications`, `tabGroups`, `downloads`, `nativeMessaging`. The workspace finds
its own tab with `runtime.getContexts` (Chrome 116+), so it does not need `tabs`.

## Planned

| Phase | Permission | Use |
|---|---|---|
| 2 | `activeTab`, `scripting`; optional host permissions per portal | Scan and fill a form on the tab the user is on, after they click. |
| 4 | `tabGroups` | DeskFlow restores a client's tabs as a group. |
| 5 | `notifications`; optional host permissions | PortalWatch alerts on monitored pages the user approved. |
| 5 | (none extra) `tabs.captureVisibleTab` under `activeTab` | ProcessBook screenshots, only on explicit user action. |
| 6 | optional host permission for the Relay server | Relay connector, only if the user connects it. |

Every change to this list must update this file and the e2e check that asserts
no host permissions are requested by default.
