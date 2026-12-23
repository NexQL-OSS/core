# NexQL tools in Copilot sessions

NexQL registers one MCP server, **NexQL**, with VS Code. Copilot sessions start it exactly as it is listed.

| | Connections the session sees |
|---|---|
| Nothing shared | The profiles in your own `~/.config/nexql/config.toml` |
| Connections shared (Pro) | Only the ones you chose |

## Share connections (Pro)

1. Run **NexQL: Share Connections with Agents…**, or open NexQL Settings, MCP, GitHub Copilot, **Choose connections…**.
2. Pick the connections. Pick none to stop sharing.
3. Start a new agent session.

Agents can read shared connections. Every write is refused.

While the window is open, NexQL keeps the passwords of the shared connections in files only your user account can read, in its own storage folder. They are removed when the window closes, or at the next start after a crash. The server definition itself contains no secrets.

SSH connections work too: NexQL opens a port on `127.0.0.1` that leads to the database, and closes it when you stop sharing or close the window. Agent access never asks about an SSH host key: connect to a new host once from the NexQL explorer first. Other programs on your computer can reach that port, but still need the database password. SSH together with `verify-full` is not available, because the certificate cannot match `127.0.0.1`.

## Check it

1. Share one connection and start a new Copilot session.
2. Ask it to list the NexQL connections: only the shared one appears.
3. Ask for `select 1` with `run_select`: it answers.
4. Ask it to create a table with `execute_sql`: the server refuses.
5. Reload the window, start a new session and repeat step 3.
