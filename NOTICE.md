# Notice

## magpie-agy-native

The core under `core/` (the local endpoint, its supervisor and their tests) started
as magpie-agy-native's (https://github.com/hina1016/magpie-agy-native, MIT) and is
developed here. Later changes in magpie-agy-native are merged in by
`npm run sync-core`, and `core/SOURCE.json` records the commit last merged.

## AGY Lab

Like magpie-agy-native, agy-extra-models was inspired by **AGY Lab**
(https://github.com/Fanch-hui/agy-lab): put a local endpoint between Antigravity's
language server and Google's Cloud Code, pass Google's traffic through, add entries
to the model catalogue, and serve those entries' generation requests elsewhere. Two
smaller ideas came from it as well: giving such entries the language server's
placeholder model enums, and answering a failed request with a status the language
server doesn't retry.

No AGY Lab code is used. Where the two differ:

| | AGY Lab | agy-extra-models |
| --- | --- | --- |
| Reaching the endpoint | rebuilds and re-signs a copy of the app | `CLOUD_CODE_URL` through the login shell; the app is unchanged |
| The 256K compaction cap | patches the language server binary | entries declare an `apiProvider` the cap doesn't apply to |
| Orchestrator roles | patches the renderer | extends the `orchestrator-model-roles` flag and keeps flag polls on Cloud Code |
| Models | its own provider setup | an endpoint you bring that speaks Gemini's format |

## Trademarks

Antigravity, agy and Google Cloud Code are Google's; this project is not affiliated
with Google, with magpie's authors, or with AGY Lab.
