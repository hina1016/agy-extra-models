# Antigravity · extra models

[简体中文](README.md) | English

> **Work in progress.** The core comes from [magpie-agy-native](https://github.com/hina1016/magpie-agy-native), where it already runs; of the parts of its own, the compatibility checks (`doctor`) work, while the setup wizard and starting at login aren't written yet. What follows describes it as it will be; the parts marked "planned" don't work yet.

`agy-extra-models` adds the models on an endpoint you bring to Antigravity's own model list, in the desktop app and in `agy` in the terminal. It is magpie-agy-native without magpie.

- Antigravity stays signed in to Google, and none of Google's models go away.
- Your models come after Google's. You can pick them in the model picker, and the Orchestrator can use them as its orchestrator or executor model.
- The app is not modified or re-signed; turn it off and everything is as before.

## What you bring

An endpoint that speaks Gemini's format (`/v1beta/models/<model>:streamGenerateContent`), and its key. This project only looks after Antigravity's side: it doesn't translate between formats, and it doesn't vouch for any gateway.

Apart from Google, hardly any provider offers Gemini's format directly, so other providers' models usually go through a gateway that turns the requests into each provider's format. To use models from several providers, a unified gateway is the easy way: one address and one key reach them all. Any gateway works as long as it takes requests in Gemini's format and passes the checks run when a model is added.

**Verified examples**

- [magpie](https://github.com/yetone/magpie) (0.1.5070). If you use magpie, install [magpie-agy-native](https://github.com/hina1016/magpie-agy-native) instead: there's no endpoint to fill in.
- [AxonHub](https://github.com/looplj/axonhub) (v1.0.0-beta12, 2026-11-29): the endpoint is the address in front of `/v1beta` or `/gemini/v1beta`. DeepSeek passed all six checks and GPT five (GPT doesn't return its thoughts); its Claude channel was rate-limited upstream at the time, so Claude wasn't tested.

Has your gateway passed the checks? Post their output in an issue and it will go on this list.

## Who it's for

- You use Antigravity and want models beyond Google's in it, without giving up your Google sign-in or Google's own models.
- You have a gateway that takes Gemini's format, or are willing to run one.
- You want long conversations compacted at the model's real context window instead of at 256K.

Only macOS is supported for now: Linux hasn't been tested end to end, and Windows is not supported yet. See [Things to know](#things-to-know) for why.

If you mind Google being able to tell your client from the stock one, this is not for you. The differences are also under [Things to know](#things-to-know).

## Quick start (planned)

Requirements: macOS, Antigravity installed, and an endpoint that speaks Gemini's format.

1. Install `agy-extra-models` (how it ships is still open: an npm package or a single executable).
2. Run `agy-extra-models setup`: enter the endpoint's address and key, then tick the models to add. The key goes into the macOS keychain, never into a file.
3. The wizard checks the endpoint first, then writes the configuration and installs the supervisor that starts at login.
4. Restart Antigravity. For `agy`, open a new terminal.
5. Open Antigravity's model picker: your models come after Google's. In a terminal, `agy models` lists them.

**To add an endpoint or a model**: `agy-extra-models add`. **To check an endpoint again**: `agy-extra-models doctor`.

## Features

- **Added, not replaced**: Google's catalogue entries stay as they are, and yours come after them. A model with reasoning levels gets a level submenu, as Gemini does.
- **Model details filled in**: the window, maximum output and levels come from the endpoint when it reports them; when it doesn't, you're asked, with [models.dev](https://models.dev)'s public figures filled in for you to accept with Enter. No model defaults are built in.
- **Compaction at the real window**: a model is compacted at its own context window, not at the 256K cap Antigravity puts on Google-hosted models.
- **Orchestrator**: your model can be the orchestrator model or the executor model, and can be mixed with Google's: Gemini plans, say, and your model carries the plan out.
- **`agy` in the terminal too**.
- **No change to the app**: Antigravity is not modified or re-signed, and it keeps updating itself. Turn it off and Antigravity goes straight to Google again.
- **It says what doesn't fit**: when a model is added, the endpoint is checked first, and a failed check names what is missing; an error says whether it came from the endpoint or from this project.

### Compatibility checks

`agy-extra-models doctor` sends an endpoint a few tiny requests to see whether its models can go into Antigravity, using a little quota. The requests are written the way the local endpoint writes its own. Later, `setup` will run the same checks when a model is added, and replies will be watched for the same things while it runs (planned).

```sh
agy-extra-models doctor --endpoint <address> --model <model> --key-file <a file holding only the key>
```

`--endpoint` is the address in front of `/v1beta`. The key can also come from `AGY_EXTRA_MODELS_KEY`. Output follows `LANG`.

| Check | When it fails |
| --- | --- |
| Gemini's format | Not added: the address only speaks OpenAI's format and needs a gateway in front of it |
| Usage reports | Not added: long conversations wouldn't be compacted in time and would overflow the window |
| Tool calls | Not added: Antigravity reads and writes files through tools |
| Tool results sent back | Not added: sent tool results the way the language server sends them, the endpoint has to answer, or every turn after a tool call fails |
| Call ids | A warning: with several calls in one turn, results may be matched to the wrong call |
| Reasoning levels | Refused levels stay out of the picker; if levels change nothing, the model gets one entry |
| Thoughts | A warning: the model's reasoning isn't shown, and caching may suffer |

## Things to know

- **Platforms**: the core is tested on macOS (Apple Silicon) only. Linux takes the same route but hasn't been tested end to end. Windows is not supported yet: `CLOUD_CODE_URL` reaches Antigravity through shell profiles, and Antigravity on Windows doesn't take its environment from a shell.
- **An undocumented mechanism**: the rerouting relies on `CLOUD_CODE_URL`, an environment variable Antigravity's language server honors. Google doesn't document it, and a later version may drop it. If that happens, this project just stops having an effect; Antigravity itself keeps working.
- **Not together with magpie-agy-native**: both use the same local port and the same shell profile block, so run one or the other.
- **It changes your shell profile**: when turned on, it writes a marked block into your login shell's profile (`~/.zshrc` for zsh) that exports `CLOUD_CODE_URL` only while the local endpoint is up. The original file is backed up before the first change, and the block is taken out when it's turned off.
- **Changes take a restart**: after turning it on or off, or changing the models, restart Antigravity; for `agy`, open a new terminal.
- **All of Antigravity's Google traffic goes through the local endpoint**: every request passes `127.0.0.1:47390`. The supervisor starts the endpoint again whenever it exits. Until it is back, an Antigravity that is already running can't reach Google; restarting Antigravity connects it to Google directly.
- **The Orchestrator trade-off**: to keep your models on the Orchestrator's candidate lists, this project sets the `use-aicode-mendel` flag to false, so flag polls stay on Cloud Code. Google can see this difference.
- **Account risk**: the requests that reach Google are Antigravity's own, passed on unchanged, apart from the flag above. But when one conversation mixes models, Google sees turns its models didn't write (see [Privacy](#privacy)). So there is no guarantee your use won't be noticed or limited. Whether to use it, and whether that fits the terms of service, is your call.

## Privacy

**Requests for your models** go to your endpoint only. They don't pass Google and don't carry your Google token.

**Requests for Google's models** pass the local endpoint to Google unchanged; the endpoint doesn't log their content.

**What still goes to Google**: both of these come from Antigravity itself, not from this project.

- When you switch back to a Google model in a conversation, the whole history goes to Google, your models' turns included.
- Antigravity's safety check (Gemini Flash Lite) sends excerpts of the last few steps, and it also writes the checkpoint summaries of long conversations.

**Kept on your machine**: the key in the macOS keychain only; the configuration, the endpoint's log (no request headers or content), placeholder numbers, reasoning signatures and shell profile backups in this project's data folder (its path is still open).

**Local only**: the endpoint listens on `127.0.0.1` only and serves only Antigravity and agy on this computer. It refuses a request whose Host isn't `127.0.0.1` or `localhost`, and one that carries `Origin` or `Sec-Fetch-Site`, as a browser's requests do, so a web page can't use your endpoint's models through it. Its control routes also need a local token.

## How it relates to magpie-agy-native

- This project started from magpie-agy-native's core (the local endpoint, its supervisor and their tests), kept in `core/`, and develops it here: changes the standalone version needs go straight into `core/`, never back into the parent.
- The parent's later changes are merged in with `npm run sync-core`. `core/SOURCE.json` records the parent commit last merged, and that commit is the base of a three-way merge: a file changed on one side only takes that side, and one changed on both is merged with `git merge-file`. A conflict leaves git's markers in the file, and the next sync waits until they are resolved.
- Only what the parent has committed is read, so commit there before syncing.

```sh
npm run sync-core     # merge magpie-agy-native's changes into core/
npm run check-core    # only show what a sync would do
npm test              # run the core's tests and the sync script's
```

## License

[MIT](LICENSE).

- The core comes from [magpie-agy-native](https://github.com/hina1016/magpie-agy-native) (MIT).
- Inspired by [AGY Lab](https://github.com/Fanch-hui/agy-lab): put a local endpoint between the language server and Google, add entries to the model catalogue, and serve those entries' generation requests. No AGY Lab code is used, and the two go about it differently; see [NOTICE.md](NOTICE.md).
- Antigravity, agy and Google Cloud Code are Google's products. This project is not affiliated with Google, with magpie's authors, or with AGY Lab.
