# paseo-plugins

Plugins for [Paseo](https://github.com/getpaseo/paseo), the desktop app for running coding agents. I run a lot of agents at once, mostly reviewing pull requests, and these fill the gaps I kept hitting. Each folder is its own plugin with its own README.

| Plugin | What it does |
| --- | --- |
| [dash](dash) | Every open workspace in two lines, grouped by what it needs from you. Review chats flag new commits and comments on their PR since they last looked, and a **Re-review** button asks the same chat to review just what changed. Can also replace the sidebar with the same groups, as the **Needs me** view. |
| [inbox](inbox) | The PRs that need you: High Priority and security reviews first, then your other review requests and your own PRs with feedback you haven't answered. **Start review** opens a review chat for any of them. |
| [chat-search](chat-search) | Search what was said in any chat, archived ones included, instead of just titles. |
| [ask](ask) | `/ask` sends a question to another chat and brings its answer back to the one you asked from. |
| [resume](resume) | After a restart or crash, lists the chats that were cut off mid-turn and continues them in one press. |
| [mcp-reconnect](mcp-reconnect) | An MCP pill on Claude and Codex chats whose servers failed or need a sign-in, showing the account the chat runs on (ZeroSub aware), with one-click sign-in per server and Reconnect, which restarts the chat's process, keeping the conversation. |
| [slack-thread](slack-thread) | Chats started from a Slack thread get a pill to open it or ask the chat to check for new replies. |
| [slack](slack) | A sidebar view of your Slack mentions, DMs and thread replies, checked every 10 minutes through your Claude Slack connection, with no Slack token. |
| [bg-tasks](bg-tasks) | Chats with background commands or agents still running get a pill listing them, how long each has run, and its latest output. |
| [vim](vim) | A vim-style normal mode: scroll the chat, switch tabs and move between panes from the keyboard. |

## Install

Each plugin installs on its own from its folder:

```bash
paseo plugin install git:AntonyToron/paseo-plugins:dash
```

They need the Paseo desktop app, version 0.11.2 or later, with `"pluginsEnabled": true` in `~/.paseo/config.json`. Press `Cmd+R` in the Paseo window after installing. Plugins are trusted, unsandboxed code, so read the source before installing.

## Development

```bash
npm install
npm run typecheck
npm test
paseo plugin install "$PWD/dash"    # once per plugin
paseo plugin reload paseo-dash      # after each change, then Cmd+R in Paseo
```

Plugins that need the daemon's filesystem or a CLI (`gh`, `lsof`) do that in their `server/` code; everything the app renders is in `client/`. Most plugins read Claude Code's transcripts on disk, and the readers are built to cope with transcripts of hundreds of megabytes.

## License

MIT
