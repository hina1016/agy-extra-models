# Antigravity · extra models

[简体中文](README.md) | English

> **Work in progress.** The core comes from [magpie-agy-native](https://github.com/hina1016/magpie-agy-native), where it already runs. The parts of its own (the setup wizard, starting at login, the compatibility checks) are written and have run against a stand-in gateway: the key goes into the keychain, launchd starts the supervisor, the endpoint hands over without a break after a new key or an update, and uninstalling leaves nothing behind. On 2026-11-30 it also ran end to end with agy on a real gateway (AxonHub). The desktop app hasn't been checked yet, and it isn't on npm yet. The parts marked "planned" don't work yet.

`agy-extra-models` adds the models on an endpoint you bring to Antigravity's own model list, in the desktop app and in `agy` in the terminal. It is magpie-agy-native without magpie.

- Antigravity stays signed in to Google, and none of Google's models go away.
- Your models come after Google's. You can pick them in the model picker, and the Orchestrator can use them as its orchestrator or executor model.
- The app is not modified or re-signed; turn it off and everything is as before.

## What you bring

An endpoint that speaks Gemini's format (`/v1beta/models/<model>:streamGenerateContent`), and its key. This project only looks after Antigravity's side: it doesn't translate between formats, and it doesn't vouch for any gateway.

Apart from Google, hardly any provider offers Gemini's format directly, so other providers' models usually go through a gateway that turns the requests into each provider's format. To use models from several providers, a unified gateway is the easy way: one address and one key reach them all. Any gateway works as long as it takes requests in Gemini's format and passes the checks run when a model is added.

**Verified examples**

- [magpie](https://github.com/yetone/magpie) (0.1.5070). If you use magpie, install [magpie-agy-native](https://github.com/hina1016/magpie-agy-native) instead: there's no endpoint to fill in.
- [AxonHub](https://github.com/looplj/axonhub) (v1.0.0-beta12, 2026-11-29): the endpoint is the address in front of `/v1beta` or `/gemini/v1beta`. DeepSeek passed all six checks and GPT five (GPT doesn't return its thoughts); its Claude channel was rate-limited upstream at the time, so Claude wasn't tested. On 2026-11-30 grok-4.7 was added with `setup` and run through agy: the model list, a tool call reading a file, the levels, and a switch back to Gemini within one conversation.

Has your gateway passed the checks? Post their output in an issue and it will go on this list.

## Who it's for

- You use Antigravity and want models beyond Google's in it, without giving up your Google sign-in or Google's own models.
- You have a gateway that takes Gemini's format, or are willing to run one.
- You want long conversations compacted at the model's real context window instead of at 256K.

Only macOS is supported for now: Linux hasn't been tested end to end, and Windows is not supported yet. See [Things to know](#things-to-know) for why.

If you mind Google being able to tell your client from the stock one, this is not for you. The differences are also under [Things to know](#things-to-know).

## Quick start

Requirements: macOS, Node.js 20 or later, Antigravity installed, and an endpoint that speaks Gemini's format.

1. Install `agy-extra-models`. It isn't on npm yet; for now, clone the repository and run `npm install -g .` in it.
2. Run `agy-extra-models setup`: enter the endpoint's address and key, then pick the models to add from the endpoint's list. The key goes into the macOS keychain, never into a file.
3. For figures the endpoint doesn't report (window, maximum output, levels) you're asked, with [models.dev](https://models.dev)'s public figures offered: press Enter to take them.
4. Each model is checked first (see [Compatibility checks](#compatibility-checks)) and goes in only if it passes. The wizard then writes the configuration, installs the supervisor that starts at login, and waits for the local endpoint to come up.
5. Restart Antigravity; for `agy`, open a new terminal. Open the model picker: your models come after Google's. In a terminal, `agy models` lists them.

| Command | What it does |
| --- | --- |
| `agy-extra-models setup` | Enter the endpoint and its key, pick models; run it again to change the key |
| `agy-extra-models add` | Add more models |
| `agy-extra-models remove <model id>` | Remove models |
| `agy-extra-models on`, `off` | Switch it on or off. Off, it no longer starts at login, and its block comes out of your shell profile |
| `agy-extra-models status` | How the configuration, the key, the supervisor, the local endpoint and the shell profile stand, and recent problems |
| `agy-extra-models doctor` | Check only; changes no configuration |
| `agy-extra-models uninstall` | Switch it off, delete the key from the keychain, and ask about the data folder |

## Configuration

The configuration is `~/.config/agy-extra-models/config.json`, which `setup`, `add` and `remove` change. It can be edited by hand too: the supervisor reads it again once it's saved, and a change to the models takes effect when Antigravity is restarted. The key isn't in this file; it's in the keychain item named `agy-extra-models`.

| Field | Meaning |
| --- | --- |
| `endpoint` | The endpoint's address, the part in front of `/v1beta` |
| `models` | The models. Each has an `id`, a `name`, `context` (window), `output` (maximum output), `levels` and `images` (whether it takes images); `from` records where each figure came from (`endpoint`, `models.dev` or `you`), and `checked` when it passed the checks |
| `on` | The switch |
| `port` | The local endpoint's port, 47390 by default |
| `shell` | Which shells are written to: `all` (the default; agy in a terminal too), `app` (Antigravity's app only), `off` (none; set `CLOUD_CODE_URL` yourself) |
| `orchestrator` | Which Orchestrator roles your models are offered for: `both` (the default), `executors` (executor model only), `off` |

Rarely needed:

- `upstream`: Google Cloud Code's address.
- `maxEntries`: the most entries to add, each reasoning level counting as one.
- `apiProvider`: the apiProvider the added entries declare; a Google one brings back the 256K cap.
- `sessionHeader`: the name of a request header. When set, requests to the endpoint carry it, with the conversation's id as its value, so a gateway can keep one conversation on one account and hit its cache more often.

## Features

- **Added, not replaced**: Google's catalogue entries stay as they are, and yours come after them. A model with reasoning levels gets a level submenu, as Gemini does.
- **Model details filled in**: the window, maximum output and levels come from the endpoint when it reports them; when it doesn't, you're asked, with [models.dev](https://models.dev)'s public figures filled in for you to accept with Enter. No model defaults are built in.
- **Compaction at the real window**: a model is compacted at its own context window, not at the 256K cap Antigravity puts on Google-hosted models. The compaction point is the window less the maximum output its entry declares (40K when that is less). The declared value is the model's own maximum output, up to 64K and to half the window, so a model with a 1M window is compacted at about 930K to 960K. It is also the most a single turn can output, thinking included.
- **Orchestrator**: your model can be the orchestrator model or the executor model, and can be mixed with Google's: Gemini plans, say, and your model carries the plan out.
- **`agy` in the terminal too**.
- **No change to the app**: Antigravity is not modified or re-signed, and it keeps updating itself. Turn it off and Antigravity goes straight to Google again.
- **It says what doesn't fit**: when a model is added, the endpoint is checked first, and a failed check names what is missing; an error says whether it came from the endpoint or from this project.

### Compatibility checks

`agy-extra-models doctor` sends an endpoint a few tiny requests to see whether its models can go into Antigravity, using a little quota. The requests are written the way the local endpoint writes its own, and each level is tried once. `setup` and `add` run the same checks when a model is added; watching replies for the same things while it runs is planned.

```sh
agy-extra-models doctor --endpoint <address> --model <model> --key-file <a file holding only the key>
```

`--endpoint` is the address in front of `/v1beta`. The key can also come from `AGY_EXTRA_MODELS_KEY`. Output follows `LANG`.

| Check | When it fails |
| --- | --- |
| Gemini's format | Not added: the address only speaks OpenAI's format and needs a gateway in front of it |
| Usage reports | Not added: long conversations wouldn't be compacted in time and would overflow the window |
| Tool calls | Not added: Antigravity reads and writes files through tools |
| Tool results sent back | Not added: sent tool results as the local endpoint passes them on, the endpoint has to answer, or every turn after a tool call fails. The local endpoint puts tool results in a user turn and gives each call its model's own signature again |
| Call ids | A warning: with several calls in one turn, results may be matched to the wrong call |
| Reasoning levels | Refused levels stay out of the picker; if levels change nothing, the model gets one entry |
| Thoughts | A warning: the model's reasoning isn't shown, and caching may suffer |

## Things to know

- **Platforms**: the core is tested on macOS (Apple Silicon) only. Linux takes the same route but hasn't been tested end to end. Windows is not supported yet: `CLOUD_CODE_URL` reaches Antigravity through shell profiles, and Antigravity on Windows doesn't take its environment from a shell.
- **An undocumented mechanism**: the rerouting relies on `CLOUD_CODE_URL`, an environment variable Antigravity's language server honors. Google doesn't document it, and a later version may drop it. If that happens, this project just stops having an effect; Antigravity itself keeps working.
- **Not together with magpie-agy-native**: both use the same local port, so run one or the other.
- **It changes your shell profile**:
  - When turned on, it writes a marked block into your login shell's profile (`~/.zshrc` for zsh). The block exports `CLOUD_CODE_URL` only while the local endpoint is up and its reply says it is this project's. If another program holds the port, magpie-agy-native's endpoint included, the block does nothing: Antigravity goes straight to Google, and your Google token isn't sent to that program.
  - Before the first change, the original file is backed up to `~/.config/agy-extra-models/backups/`.
  - When it's turned off (`off` or `uninstall`), the block is taken out and the file is as it was before. A profile this project created is deleted once it is empty again.
  - If you remove this project without `uninstall`, delete the lines from `# >>> agy-extra-models >>>` to `# <<< agy-extra-models <<<` yourself. They can be in `~/.zshrc`, `~/.bash_profile`, `~/.bash_login`, `~/.profile` or `~/.config/fish/config.fish`. Until you do, the block does nothing while no endpoint of this project answers on the port.
  - To keep your shell profile as it is, set `shell` to `off` and set `CLOUD_CODE_URL` yourself.
- **Changes take a restart**: after turning it on or off, or changing the models, restart Antigravity; for `agy`, open a new terminal.
- **A supervisor that starts at login**: `setup` installs a LaunchAgent in `~/Library/LaunchAgents` that starts the supervisor at login, and the supervisor starts the local endpoint. macOS lists it among the background items in System Settings > General > Login Items & Extensions; switched off there, it no longer starts at login. After a new key or an update of this project, the local endpoint hands over to a new one without cutting a request in progress.
- **All of Antigravity's Google traffic goes through the local endpoint**: every request passes `127.0.0.1:47390`. The supervisor starts the endpoint again whenever it exits. Until it is back, an Antigravity that is already running can't reach Google; restarting Antigravity connects it to Google directly.
- **No proxy setting**: agy-extra-models connects to Google, to your endpoint and to models.dev directly, and setting `HTTPS_PROXY` doesn't change that. If your network reaches them only through a proxy, set one up yourself that covers every program on your Mac, such as a VPN or a proxy tool's TUN mode.
- **The Orchestrator trade-off**: to keep your models on the Orchestrator's candidate lists, this project sets the `use-aicode-mendel` flag to false, so flag polls stay on Cloud Code. Google can see this difference.
- **Account risk**:
  - The local endpoint sends Antigravity's requests on to Google itself, with Node's HTTP client rather than the language server's Go client. The bodies go on as they are, and so do the headers: the ones the language server sends, in its order and spelling, with Host naming Google, and nothing added. The connection is still not the same: the TLS library is Node's OpenSSL rather than Go's, and it is HTTP/1.1. That is so for every request from your account, not only for the flag above.
  - When one conversation mixes models, Google also sees turns its models didn't write (see [Privacy](#privacy)).
  - So Google can tell this setup from the stock client, and there is no guarantee your use won't be noticed or limited. Whether to use it, and whether that fits the terms of service, is your call.

## Privacy

**Requests for your models** go to your endpoint only. They don't pass Google and don't carry your Google token.

**Requests for Google's models** pass the local endpoint to Google with their bodies unchanged (for how the connection differs, see the account risk under [Things to know](#things-to-know)); the endpoint doesn't log their content.

**What still goes to Google**: both of these come from Antigravity itself, not from this project.

- When you switch back to a Google model in a conversation, the whole history goes to Google, your models' turns included.
- Antigravity's safety check (Gemini Flash Lite) sends excerpts of the last few steps, and it also writes the checkpoint summaries of long conversations.

**Kept on your machine**: the key in the macOS keychain only; the supervisor reads it when it starts and hands it to the local endpoint in its environment, never through a file. The configuration, the endpoint's log (no request content or tokens; for a refused request, the header it was refused for), placeholder numbers, reasoning signatures, a cached copy of models.dev's data, shell profile backups and a note of each profile this project created are in `~/.config/agy-extra-models/`.

**Local only**: the endpoint listens on `127.0.0.1` only and serves only Antigravity and agy on this computer:
- the Host has to be `127.0.0.1:<port>` or `localhost:<port>`;
- a request that carries `Origin` or any `Sec-Fetch-*` header, as a browser's requests do, is refused;
- a generation request also has to be `Content-Type: application/json`.

So a web page can't use your endpoint's models through it, or reach Google through it. Its control routes also need a local token.

## How it relates to magpie-agy-native

- This project started from magpie-agy-native's core (the local endpoint, its supervisor and their tests), kept in `core/`, and develops it here: changes the standalone version needs go straight into `core/`, never back into the parent. There, magpie's plugin host runs the supervisor; here, launchd does (`src/runner.mjs`).
- The parent's later changes are merged in with `npm run sync-core`. `core/SOURCE.json` records the parent commit last merged, and that commit is the base of a three-way merge: a file changed on one side only takes that side, and one changed on both is merged with `git merge-file`. A conflict leaves git's markers in the file, and the next sync waits until they are resolved.
- Only what the parent has committed is read, so commit there before syncing.

```sh
npm run sync-core     # merge magpie-agy-native's changes into core/
npm run check-core    # only show what a sync would do
npm test              # run the core's tests and this project's own
```

## License

[MIT](LICENSE).

- The core comes from [magpie-agy-native](https://github.com/hina1016/magpie-agy-native) (MIT).
- Inspired by [AGY Lab](https://github.com/Fanch-hui/agy-lab): put a local endpoint between the language server and Google, add entries to the model catalogue, and serve those entries' generation requests. No AGY Lab code is used, and the two go about it differently; see [NOTICE.md](NOTICE.md).
- Antigravity, agy and Google Cloud Code are Google's products. This project is not affiliated with Google, with magpie's authors, or with AGY Lab.
