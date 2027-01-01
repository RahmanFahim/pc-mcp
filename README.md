# pc-mcp

A local MCP server that lets Claude, or any MCP client, work with this Windows PC. It runs over stdio, so it opens no network port.

## Tools

| Area | Tools |
|---|---|
| Files | `list_directory` `file_info` `read_file` `find_files` `search_in_files` `largest_files` `write_file` `edit_file` `create_folder` `copy` `move` `recycle` `zip` `unzip` |
| System | `system_info` `list_processes` `stop_process` `network_info` `ping` `list_services` `event_log` `startup_items` `installed_apps` `search_packages` `list_updates` |
| Desktop | `list_windows` `window_control` `screenshot` `open_app` `open_path` `open_url` `read_clipboard` `set_clipboard` `volume` `media_key` `brightness` `notify` `speak` `lock_pc` `convert_media` |
| Full mode only | `run_powershell` `type_text` `mouse` `service_control` `install_package` `uninstall_package` `power` |

## Settings: `config.json`

Restart the client after a change.

- `mode`
  - `readonly`: looks, changes nothing.
  - `standard` (default): also changes files, windows, sound and so on, inside the limits below.
  - `full`: adds the last row of the table. **These tools can do anything your account can, so the folder limits no longer protect you.** Keep your client's approval prompt on for them.
- `readRoots`, `writeRoots`: folders the file tools may read and change.
- `extraProtected`: more folders to block. AppData, SSH keys, cloud and AI-tool logins, PowerShell profiles and files such as `.env` and `*.pem` are always blocked. To open one folder inside a blocked one, list that exact folder as a root.
- `disabledTools`: tool names to hide.

## Safety

- Deleting uses the Recycle Bin. Copy, move, zip, unzip and convert never overwrite.
- The server cannot change its own folder through the file tools, so it cannot raise its own mode.
- Each call is recorded in `logs/audit.jsonl`. File contents and typed or copied text are left out; PowerShell scripts are kept.
- Web pages, files and screenshots can contain text written to trick an AI. Read approval prompts before accepting, above all in full mode.

## Connect

Needs Node 20 or later. `convert_media` needs ffmpeg. Run `npm install` here once, then add this to the client's MCP settings with the real path:

```json
{ "mcpServers": { "pc": { "command": "node", "args": ["C:\\path\\to\\pc-mcp\\src\\server.js"] } } }
```

## Test

`npm test`. It briefly opens Character Map, shows a notification and leaves one small file in the Recycle Bin. It does not exercise `lock_pc`, `power`, `media_key`, successful installs, uninstalls or service changes, or successful `open_path` and `open_url` calls.

## License

[MIT](LICENSE)
