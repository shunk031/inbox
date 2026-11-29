# Differences on purpose: Stop question guard in omp

Part of [the look map](../looks.md#omp).

| Topic                                       | omp            | Why                                                                                                                                                                      | Where                                                                   |
| ------------------------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------- |
| Stop question guard (`stop-question-guard`) | Not supported. | The guard runs in Claude Code's [Stop hook][claude-stop]; omp runs [`agent_end` after the reply][omp-turn] and its [extension handler type][omp-types] returns no result. | `omp/src/host.ts`, `omp/src/host-turns.ts#L37-L39`, `hooks/client-support-omp.ts` |

[claude-stop]: https://code.claude.com/docs/en/hooks#stop
[omp-turn]: ../../omp/src/host-turns.ts#L37-L39
[omp-types]: https://github.com/can1357/oh-my-pi/blob/v18.18.5/packages/coding-agent/src/extensibility/extensions/types.ts#L1819-L1908
