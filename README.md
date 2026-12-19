<p align="center"><img src="web/favicon.svg" width="112" height="112" alt="Switchyard"></p>

<h1 align="center">Switchyard</h1>

<p align="center"><b>Your Kubernetes clusters as a transit map.</b></p>

<p align="center">A tool of <a href="https://github.com/fatihacan1/dispatch-app">Dispatch</a> · Rust · SSH tunnels · local page on port 3270</p>

![Every app is a line from its address to its disk](docs/map.png)

Most Kubernetes tools show fifty lists and leave it to you to put them together. Switchyard draws the line instead: a web
address comes in through an **Ingress**, reaches a **Service**, then the **Pods** of an app, and ends at its **disk**. When something is
broken, the line is cut exactly there, and one plain sentence says why.

## What it does

- **The map.** Every app with its addresses, service, copies and disks. Ingress, Traefik IngressRoute and Gateway API are understood.
- **What needs a look.** Crashing apps, images that cannot be downloaded, addresses that lead nowhere, full disks, failed jobs,
  machines under pressure, and databases that have a public port.
- **Open here.** One press brings a service to `localhost`, like `kubectl port-forward`, and it finds the next pod by itself when the
  old one is gone.
- **The command behind every button.** Restart, number of copies, going back to an earlier version, replacing a pod: you see what will
  happen and the `kubectl` command for it before you say yes.
- **Logs** of all copies in one place, also from before a crash. **A shell** inside a pod. **Settings** from ConfigMaps and Secrets. **YAML**
  to read and edit.
- **Jobs** with their timetable in words, their last runs and their logs, and a button to run one now.
- **Everything else** too: every kind the cluster knows, your own CRDs included, with the same columns `kubectl get` prints, and Helm
  releases.
- **Many clusters**, one switch. Your own servers over SSH; EKS, AKS, GKE, Docker Desktop and the rest from your kubeconfig.
- **Made for a phone as well.** The same page works from 360 pixels up, and `/api/summary` gives a small answer for a widget.

<p align="center"><img src="docs/phone-map.png" width="270" alt="The map on a phone"> <img src="docs/phone-app.png" width="270" alt="One app on a phone"> <img src="docs/phone-logs.png" width="270" alt="Logs on a phone"></p>

## Run

You need [Rust](https://rustup.rs) 1.95 or newer, and `ssh` for clusters on your own servers.

```bash
cargo run --release        # http://127.0.0.1:3270
```

In Dispatch, add it by hand as a tool (`~/.dispatch/custom-tools.json`):

```json
{ "id": "switchyard", "name": "Switchyard", "command": "npm run switchyard", "cwd": "<this folder>", "page": "http://127.0.0.1:3270", "autostart": true, "agents": true }
```

`SWITCHYARD_PORT` changes the port and `SWITCHYARD_DATA` the folder for the list of clusters (default: `data`).

## Add a cluster

**Your own server** (k3s, RKE2, kubeadm): press the name at the top, then *Add a cluster*, and give its SSH address. Switchyard reads the
kubeconfig over SSH and talks to the cluster through a tunnel, so port 6443 stays closed to the internet.

**AWS, Azure, Google Cloud**: the same page shows the one command that adds the cluster to your kubeconfig. Every context in it appears by
itself.

The list is kept in `data/clusters.json`, which is never committed. [clusters.example.json](clusters.example.json) shows every field. Two of them can
only be set in the file: `sshOpts` (extra arguments for `ssh`) and `kubeconfigCommand` (a remote command that prints the kubeconfig).

## Security

- **Locked at first.** A cluster is only for looking until you unlock it. The server refuses changes and shells before that, not only
  the page.
- **Only this computer.** It listens on `127.0.0.1` and refuses other websites (Origin), borrowed domains (Host) and changes without its
  own header.
- **Secrets stay in the cluster** until you press *Show* on one key. Their values are left out of the YAML too.
- **Kubeconfigs from servers are kept in memory only**, and one that wants to start a program on your computer is refused.
- **No telemetry, no account.** Besides your clusters it contacts nothing, with one exception: when a database has a public port, it tries
  that port once every five minutes to tell you whether it really answers.

A new server's SSH host key is accepted and remembered the first time, and a changed key is refused.

Anyone who can run programs as you on this computer can also use an unlocked cluster through it. Lock it again when you are done.

## For scripts and agents

`GET /help` lists the whole local API. Changes need the header `X-Switchyard: 1` and an unlocked cluster.

## How it is made

| Part | What |
| --- | --- |
| `src/cluster.rs` | The list of clusters, the SSH tunnels, reconnecting |
| `src/map.rs` | Turns the raw lists of Kubernetes into lines, and finds what is wrong |
| `src/act.rs` | Reading and changing single objects |
| `src/forward.rs`, `src/shell.rs` | Open here, and the terminal |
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
[htm](https://github.com/developit/htm) (Apache-2.0) and [xterm.js](https://xtermjs.org) (MIT) are in `web/vendor`. Their
licenses are in [THIRD_PARTY_LICENSES.txt](THIRD_PARTY_LICENSES.txt).

## License

MIT. Use it, change it, ship it, sell it. See [LICENSE](LICENSE).
