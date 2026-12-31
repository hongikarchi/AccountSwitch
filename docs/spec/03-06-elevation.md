### 3.6 Elevation

Items with `mayElevate` show "권한 확인 창이 뜨면 '예'를 누르세요. 창이 안 보이면 작업 표시줄을 확인하세요." while running. A declined prompt ends the item as `failed` with reason `ELEVATION_DECLINED` and the message "권한 확인에서 '아니요'를 눌렀습니다.", and does not start the fallback. Prefer user-scope installs where a package offers them.

Exit codes that mean declined, as a Node child process reports them:

| Command | Exit code |
|---|---|
| winget, any package | `2316632332` (`0x8A15010C`, `INSTALL_CANCELLED_BY_USER`); winget maps MSI and bundle `1602` and Inno `2` and `5` to it |
| Git fallback (Inno Setup) | `2` |
| Node and Blender MSI fallback through `msiexec`, Python and C++ runtime fallback bundles | `1602` or `1223` (**verify** by pressing 아니요 once on a real prompt, #2) |

Other winget exit codes end the item without its fallback, because a second installer would bypass the reason. The item is still checked again first: installed means `done`. Any exit code not listed here still moves to the fallback. Values come from winget's own `returnCodes.md` (https://github.com/microsoft/winget-cli/blob/master/doc/windows/package-manager/winget/returnCodes.md, read 2026-11-06), shown as a Node child process reports them, unsigned.

| Hex | Unsigned | winget name | Reason | Ends as | Korean message says |
|---|---|---|---|---|---|
| `0x8A15002B` | `2316632107` | `UPDATE_NOT_APPLICABLE` | `WINGET_ALREADY_INSTALLED` | `failed` | it says installed but is not detected |
| `0x8A15010D` | `2316632333` | `INSTALL_ALREADY_INSTALLED` | `WINGET_ALREADY_INSTALLED` | `failed` | same |
| `0x8A150061` | `2316632161` | `PACKAGE_ALREADY_INSTALLED` | `WINGET_ALREADY_INSTALLED` | `failed` | same |
| `0x8A15010E` | `2316632334` | `INSTALL_DOWNGRADE` | `WINGET_NEWER_INSTALLED` | `needs-user` | a newer version is there and stays |
| `0x8A15010F` | `2316632335` | `INSTALL_BLOCKED_BY_POLICY` | `WINGET_BLOCKED_BY_POLICY` | `needs-user` | a company or school policy blocks it |
| `0x8A15003A` | `2316632122` | `BLOCKED_BY_POLICY` | `WINGET_BLOCKED_BY_POLICY` | `needs-user` | same |
| `0x8A150102` | `2316632322` | `INSTALL_INSTALL_IN_PROGRESS` | `WINGET_INSTALL_IN_PROGRESS` | `failed` | another install is running; try again after |
| `0x8A150101` | `2316632321` | `INSTALL_PACKAGE_IN_USE` | `WINGET_APP_IN_USE` | `failed` | the program is in use; close it and try again |
| `0x8A150103` | `2316632323` | `INSTALL_FILE_IN_USE` | `WINGET_APP_IN_USE` | `failed` | same |
| `0x8A150111` | `2316632337` | `INSTALL_PACKAGE_IN_USE_BY_APPLICATION` | `WINGET_APP_IN_USE` | `failed` | same |
| `0x8A150105` | `2316632325` | `INSTALL_DISK_FULL` | `WINGET_DISK_FULL` | `failed` | not enough disk space |
| `0x8A150109` | `2316632329` | `INSTALL_REBOOT_REQUIRED_TO_FINISH` | `WINGET_REBOOT_REQUIRED` | `needs-user` | restart the PC, then try again |
| `0x8A15010A` | `2316632330` | `INSTALL_REBOOT_REQUIRED_FOR_INSTALL` | `WINGET_REBOOT_REQUIRED` | `needs-user` | same |
| `0x8A15010B` | `2316632331` | `INSTALL_REBOOT_INITIATED` | `WINGET_REBOOT_REQUIRED` | `needs-user` | the PC may restart soon; save open files |

Restarts: no installer of ours may restart the PC by itself, since a file in use could otherwise cost the user an unsaved model. The MSI, Python and C++ runtime fallbacks pass `/norestart` and Git's passes `/NORESTART`. Exit `3010` or `1641` from any step, and the three `REBOOT` codes above, mean a restart is pending: an item the check then finds is `done` and its message says to restart; otherwise it ends `needs-user` with reason `REBOOT_PENDING` (`WINGET_REBOOT_REQUIRED` for winget) and starts no fallback.
