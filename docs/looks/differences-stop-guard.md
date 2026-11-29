# Differences on purpose: Stop question guard

Part of [the look map](../looks.md#differences-on-purpose).

| Topic                                       | Terminal                                                                                                                                                                                                                                   | Desktop           | Codex | Why                                                                                                                                                                                                                              | Where                                                                                       |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------- | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Stop question guard (`stop-question-guard`) | Blocks once via [`questionStopResult`][question-stop] when the final reply has a line starting `❓` outside a fenced code block and no `record` or `close` call happened in the turn. The retry passes when `stop_hook_active` is true. | Same as terminal. | None. | Claude Code's [Stop hook][claude-stop] exposes `last_assistant_message` and `stop_hook_active` to the mod. Codex runs a separate hook host through [`detachedUpdate`][codex-update], wired by [`hook-main.ts:16`][codex-hook]. | `hooks/register.tsx#L2746-L2748`, `hooks/mod-state.ts`, `hooks/claude.ts#L46-L64`           |

[claude-stop]: https://code.claude.com/docs/en/hooks#stop
[question-stop]: ../../hooks/claude.ts#L46-L64
[codex-update]: ../../codex/src/detached-update.ts#L10-L21
[codex-hook]: ../../codex/src/hook-main.ts#L16
