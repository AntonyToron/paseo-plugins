# paseo-mcp-reconnect

See which of a [Paseo](https://github.com/getpaseo/paseo) chat's MCP servers are down or need a sign-in, sign in to each with one click, and reconnect them without starting a new session. Works for Claude and Codex chats, and with several accounts through ZeroSub.

Claude's own `/mcp` needs its interactive terminal UI, which Paseo doesn't run, so when an MCP server drops there's no way to fix it from inside the chat. This plugin signs in for you and restarts the chat's process, keeping the conversation.

## Usage

Chats with servers that need you get an **MCP** pill on their composer with how many. Pressing it shows the account the chat runs on and every server that needs attention:

- **Needs sign-in**: **Sign in** signs that account in to the server and opens the sign-in page in your browser. Once you finish there, the plugin checks the server and reconnects the chat, or does so when its turn ends if it's busy.
- **Reconnect to use**: the account reaches these now, but the chat's process still has them down. **Reconnect chat** fixes them.
- **Failed**, with the reason.
- **Ignore** stops a server you don't use from counting, in every chat.

**Reconnect** restarts the chat's process and confirms it reopened. A restart stops the chat's background work, and child chats keep their old servers, so when the chat has either, Reconnect first says what's running and offers **Reconnect with child chats** (its idle child chats restart too; ones mid-turn are left alone) or **Just this chat**. **Check** checks the account's servers again. `/mcp-reconnect` in a chat reconnects it straight away, and `/mcp-reconnect all` takes its idle child chats along. Neither runs while the chat is mid-turn, since a restart would cut the turn off.

## Where the state comes from

Each chat runs on an account: with [ZeroSub](https://github.com/kapybara-org/zerosub), the one ZeroSub put it on, else the CLI's own login. Checks and sign-ins run as that account, so a sign-in lands where the chat will use it.

- **Claude**: what the chat's process last recorded in its transcript, which it writes only when its tools change, combined with a live `claude mcp list` as the account, in the chat's folder (about 10 seconds). A live check runs when you open the popover, after a sign-in or reconnect, and every 10 minutes for chats used in the last half hour.
- **Codex**: which servers' tools the chat's session log shows, compared with `codex mcp list` for the account. A server that isn't signed in needs a sign-in, and one that never came up though Codex worked well past its startup timeout failed. Codex never records a server dropping, so one that went down mid-chat still shows as connected. The popover also lists the ChatGPT apps the chat can use.

Sign-ins run `claude mcp login` or `codex mcp login` in the background (Claude's under `script`, which it needs for a terminal), and give up after 10 minutes.

## Install

Requires the Paseo desktop app, version 0.17 or later, on macOS or Linux. Plugins are trusted, unsandboxed code, so read the source before installing.

```bash
paseo plugin install git:AntonyToron/paseo-plugins:mcp-reconnect
```

Press `Cmd+R` in the Paseo window after installing.
