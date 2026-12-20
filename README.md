# claude-mod: Control Deck

A mod for Claude Code. It hands smaller work to cheaper models, shows how much of your 5-hour limit and context window you have left, and tells you when a turn has finished.

## Install

You need Claude Code 2.1.353 or newer. Check with `claude --version`.

```
claude plugin marketplace add Rajvardhansingh1/claude-mod
claude plugin install control-deck@claudemod
```

Start a new session and type `/deck`. You should see five features, all on.

You can also install from the prompt of a terminal session:

```
/plugin install control-deck --marketplace Rajvardhansingh1/claude-mod
```

The VS Code extension reads the same user settings, so one install covers both.

A mod is code that runs inside Claude Code with your permissions. This one is small; read [register.tsx](control-deck/hooks/register.tsx) before you install it, as you would with any mod.

## What it does

| Feature | Name in `/deck` | Behavior |
|---|---|---|
| Subagent router | `router` | Tells the main model to give smaller work to Haiku or Sonnet subagents. For a multi-step task it first says what it will delegate and what it keeps. Asks you before one runs on a smaller or larger model than yours. The session keeps its own model. |
| 5-hour limit meter | `limit` | Percentage left and reset time, after the first reply. Needs a plan that reports this limit. |
| Context meter | `context` | Tokens used out of the window size, with a Compact button. |
| Done notification | `notify` | A desktop notification when a turn finishes. |
| Prompt coach | `coach` | If a prompt is missing something, suggests a rewrite. Pick it and it goes into your prompt box to edit and send. |

Turn any of them off with `/deck <name> off`, back on with `/deck <name> on`, or use `/deck all off`. `/deck` also opens a pane with toggle buttons, and `/deck test` sends a test notification. Your choices are kept between sessions.

Turning the context meter off only hides it. Claude Code still compacts as usual.

## How it can reduce token use and cost

I have not measured the savings, so there are no figures here. This is how it works.

Your main session stays on the model you picked for its whole life. The mod never switches it, because changing models in the middle of a conversation throws away the prompt cache, and the conversation then has to be processed again.

Instead, the main model is told to delegate. When a piece of work is small and well defined, such as a search, a rename or a clearly scoped fix, it starts a subagent on Haiku or Sonnet, writes it a brief and checks the result. The subagent begins with an empty context, so it works through that task without carrying your whole conversation, and its tokens are billed at the smaller model's rate. Only its report comes back to the main session.

This does not always come out cheaper:

- Writing the brief and reading the report cost main-model tokens. For a one-line edit that is more than doing it directly, and the model is told to keep such tasks.
- Every subagent has its own startup cost, and its usage counts against your limit.
- The delegation instructions are added to your conversation once, and again after a compaction.
- The prompt coach makes one small Haiku call for each prompt of 25 characters or more. Turn it off if you don't want that.
- The main model decides what to delegate, so it will not delegate every time it could.

To see whether it helps you, run similar tasks with `/deck router on` and `off` in separate sessions and compare the numbers from `/usage`.

## Approving another model

Before a subagent runs on a smaller model than your main one, you get three choices: Yes, Yes for this session, or No. A larger model costs more, so it is asked every time, Yes or No. No runs it on your main model. Where nobody can be asked, as in `claude -p`, it also runs on your main model.

Your session's model does not change: Claude is told to use a subagent and report back, and the mod refuses its own `SwitchModel` calls. `/model` run by you works as usual.

If you pick a suggested prompt and it cannot be put in the prompt box (or your prompt has an attachment), it is sent directly.

## Compact shortcut (optional, terminal)

The mod does not change your key bindings. To compact with `ctrl+x ctrl+p`, add this to `~/.claude/keybindings.json`:

```json
{
  "bindings": [
    { "context": "Chat", "bindings": { "ctrl+x ctrl+p": "command:compact" } }
  ]
}
```

## Update and remove

```
claude plugin marketplace update claudemod
claude plugin update control-deck@claudemod
claude plugin uninstall control-deck@claudemod
```

## What has been tested

Built and tested on Windows 11 with Claude Code 2.1.353. The unit tests pass, `/deck` loads in the terminal and VS Code builds, and a subagent could be resumed with a follow-up.

Not yet checked on screen: the approval dialog and the meter row. If your editor does not draw the row, `/deck` prints the same figures. macOS and Linux are untested. The notification falls back to Claude Code's own notifier there.

Older versions: 2.1.280 needed `"env": { "CLAUDE_CODE_ENABLE_FUNCTION_HOOKS": "1" }` in `~/.claude/settings.json` and could not resume a subagent. Mods are an early-access part of Claude Code, so an update may break this one.

## Develop

```
claude plugin validate control-deck
claude plugin test control-deck
```

## License

MIT
