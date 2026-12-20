<p align="center"><img src="web/favicon.svg" width="112" height="112" alt="Yard"></p>

<h1 align="center">Yard</h1>

<p align="center"><b>See what runs in your Kubernetes cluster, and where it is broken.</b></p>

<p align="center">A tool of <a href="https://github.com/fatihacan1/dispatch-app">Dispatch</a> · Rust · SSH tunnels · local page on port 3270</p>

![Every app is one row, from its web address to its disk](docs/apps.png)

Most Kubernetes tools show fifty lists and leave it to you to put them together. Yard shows one row per app and reads like a request
travels: a web address (**Ingress**) leads to a **Service**, that leads to the **Pods**, and those use a **Volume**. When something is
broken, the row is cut exactly there, and one plain sentence says why.

## What it does

- **Apps.** Every app with its addresses, service, pods, disks, CPU and memory, by namespace. Ingress, Traefik IngressRoute and Gateway
  API are understood.
- **What needs a look.** Crashing apps, images that cannot be downloaded, addresses that lead nowhere, full disks, failed jobs,
  machines under pressure, and databases that have a public port.
- **Open here.** One press brings a service to `localhost`, like `kubectl port-forward`, on a port you may choose, and it finds the next pod by itself when the
  old one is gone.
- **The command behind every button.** Restart, number of copies, going back to an earlier version, replacing a pod: you see what will
  happen and the `kubectl` command for it before you say yes.
- **Logs** of all copies in one place, also from before a crash. **A shell** inside a pod, with a helper container when the pod has none. **Settings** from ConfigMaps and Secrets, changed
  key by key. What Kubernetes said about an app, what each version changed, its limits and health checks, and its load of the last hours.
- **YAML in a real editor**: colours, folding, search, completion, mistakes marked while you type, and the changed lines before you save.
- **Make and delete.** *New* takes YAML like `kubectl apply`. The cluster checks it first and the page shows what would change. Any object can be
  deleted, and a machine can be emptied before a restart.
- **Jobs**, one line each: the timetable in words, the last runs as dots, the result, the log, and a button to run one now.
- **Made for a company's cluster too.** Yard reads every list once and then follows the changes, so hundreds of apps open at once and
  a machine that does not answer holds nothing up. A sign-in that may see only its own team's namespaces works as well.
- **Resources.** Every kind the cluster knows, your own CRDs included, sorted by purpose and counted. One search finds pods, apps,
  addresses and volumes. Lists have the same columns `kubectl get` prints.
- **Many clusters**, one switch. Your own servers over SSH; EKS, AKS, GKE, Docker Desktop and the rest from your kubeconfig.
- **Made for a phone as well.** The same page works from 360 pixels up, and `/api/summary` gives a small answer for a widget.

No cluster at hand? Pick **Example** in the list of clusters: a full made-up shop that lives only in your browser. All pictures here show it.

![Every kind of object, sorted by purpose and counted](docs/resources.png)

<p align="center"><img src="docs/phone-apps.png" width="270" alt="The apps on a phone"> <img src="docs/phone-app.png" width="270" alt="One app on a phone"> <img src="docs/phone-logs.png" width="270" alt="Logs on a phone"></p>

## Run

**In Dispatch:** open *Tools > Market* and install Yard. That is all.

**Without Dispatch** you need [Node](https://nodejs.org) 20 or newer, and `ssh` for clusters on your own servers:

```bash
git clone https://github.com/fatihacan1/dispatch-yard
cd dispatch-yard
npm install        # gets the program
npm run yard       # http://127.0.0.1:3270
```

On Windows `npm install` downloads the built program from the branch [`bin`](https://github.com/fatihacan1/dispatch-yard/tree/bin) and checks it.
On a Mac or Linux it builds it, which needs [Rust](https://rustup.rs) 1.95 or newer.

To work on Yard, run `cargo run --release`. From then on `npm run yard` uses what you build in that folder.

`YARD_PORT` changes the port and `YARD_DATA` the folder for the list of clusters (default: `data`).

## Add a cluster

**Your own server** (k3s, RKE2, kubeadm): press the name at the top, then *Add a cluster*. Servers you keep in Dispatch are listed there with
their pictures; for another one give its SSH address. Yard reads the
kubeconfig over SSH and talks to the cluster through a tunnel, so port 6443 stays closed to the internet.

**AWS, Azure, Google Cloud**: the same page shows the one command that adds the cluster to your kubeconfig. Every context in it appears by
itself.

The list is kept in `data/clusters.json`, which is never committed. [clusters.example.json](clusters.example.json) shows every field. Two of them can
only be set in the file: `sshOpts` (extra arguments for `ssh`) and `kubeconfigCommand` (a remote command that prints the kubeconfig).

## Security

- **Locked at first.** A cluster is only for looking until you unlock it, and locks again after an hour without a change. The server refuses changes and shells before that, not only
  the page.
- **Only this computer.** It listens on `127.0.0.1` and refuses other websites (Origin), borrowed domains (Host) and changes without its
  own header.
- **Secrets stay in the cluster** until you press *Show* on one key. Their values are left out of the YAML too.
- **Kubeconfigs from servers are kept in memory only**, and one that wants to start a program on your computer is refused.
- **SSH passwords** are asked for on the page when a server wants one, and kept in memory only. The ones saved in Dispatch are not opened.
- **No telemetry, no account.** Besides your clusters it contacts nothing, with one exception: when a database has a public port, it tries
  that port once every five minutes to tell you whether it really answers.

A new server's SSH host key is accepted and remembered the first time, and a changed key is refused.

Anyone who can run programs as you on this computer can also use an unlocked cluster through it. Lock it again when you are done.

## For scripts and agents

`GET /help` lists the whole local API. Changes need the header `X-Yard: 1` and an unlocked cluster.

## How it is made

| Part | What |
| --- | --- |
| `src/cluster.rs` | The list of clusters, the SSH tunnels, reconnecting |
| `src/map.rs` | Turns the raw lists of Kubernetes into apps, and finds what is wrong |
| `src/act.rs` | Reading and changing single objects |
| `src/store.rs` | The live picture of a cluster, kept with watches |
| `src/forward.rs`, `src/shell.rs` | Open here, and the terminal |
| `web/demo.js` | The example cluster |
| `web/` | The page: plain JavaScript with Preact, no build step, packed into the program |

## Tests

```bash
cargo test                             # the map, paths, names
kubectl apply -f demo/demo.yaml        # a small shop with some things broken on purpose
node tests/page.mjs                    # drives the page in a browser (Playwright)
kubectl delete namespace shop
```

## Credits

Logos of other products belong to their owners; the files come from [Devicon](https://devicon.dev) (MIT), [Simple Icons](https://simpleicons.org) (CC0) and
[gilbarbara/logos](https://github.com/gilbarbara/logos) (CC0). Fonts: Schibsted Grotesk, IBM Plex Sans and Spline Sans Mono (OFL). [Preact](https://preactjs.com),
[htm](https://github.com/developit/htm) (Apache-2.0) [xterm.js](https://xtermjs.org) (MIT) and [CodeMirror](https://codemirror.net) (MIT, built in `tools/editor`) are in `web/vendor`. Their
licenses are in [THIRD_PARTY_LICENSES.txt](THIRD_PARTY_LICENSES.txt).

## License

MIT. Use it, change it, ship it, sell it. See [LICENSE](LICENSE).
