const RELAYS = ["wss://relay.damus.io", "wss://nos.lol", "wss://relay.nostr.band"];
const DEFAULT_TAGS = ["ひとこと", "一言", "photodiary"];
const MAX_EVENTS = 60;
const feed = document.querySelector("#feed");
const emptyState = document.querySelector("#empty-state");
const feedCount = document.querySelector("#feed-count");
const statusDot = document.querySelector("#status-dot");
const statusText = document.querySelector("#status-text");
const relayList = document.querySelector("#relay-list");
const tagRow = document.querySelector("#tag-row");
const filterTags = document.querySelector("#filter-tags");
const dialog = document.querySelector("#compose-dialog");
const formMessage = document.querySelector("#form-message");
const events = new Map();
const profiles = new Map();
const profileLookups = new Set();
let selectedTag = "すべて";
let ended = false;
const relaySockets = new Set();
const relayStates = new Map();
let relayGeneration = 0;
let loadDeadline;

function setStatus(state, text) {
  statusDot.classList.toggle("online", state === "online");
  statusText.textContent = text;
}
function renderRelayStatus() {
  const connectedCount = [...relayStates.values()].filter((state) => state === "connected").length;
  const connecting = [...relayStates.values()].some((state) => state === "connecting");
  setStatus(connectedCount ? "online" : "offline", connectedCount
    ? `受信リレー ${connectedCount}/${RELAYS.length}`
    : connecting ? "リレーに接続中" : "リレー未接続");
  relayList.replaceChildren(...RELAYS.map((url) => {
    const state = relayStates.get(url) || "未接続";
    const item = document.createElement("li");
    const name = document.createElement("span");
    name.className = "relay-name";
    name.textContent = url.replace(/^wss:\/\//, "");
    const status = document.createElement("span");
    status.className = `relay-state relay-state-${state}`;
    status.textContent = state === "connected" ? "接続中" : state === "connecting" ? "接続中…" : "未接続";
    item.append(name, status);
    return item;
  }));
}
function renderTags() {
  const choices = ["すべて", ...DEFAULT_TAGS];
  filterTags.textContent = selectedTag === "すべて" ? DEFAULT_TAGS.map((tag) => `#${tag}`).join("・") : `#${selectedTag}`;
  tagRow.replaceChildren(...choices.map((tag) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `tag-chip${tag === selectedTag ? " active" : ""}`;
    button.textContent = tag === "すべて" ? tag : `#${tag}`;
    button.setAttribute("aria-pressed", String(tag === selectedTag));
    button.addEventListener("click", () => {
      selectedTag = tag;
      for (const socket of relaySockets) socket.close();
      relaySockets.clear();
      events.clear();
      feed.replaceChildren();
      emptyState.hidden = true;
      ended = false;
      renderTags();
      connectRelays();
    });
    return button;
  }));
}
function shortId(pubkey) { return `${pubkey.slice(0, 8)}…${pubkey.slice(-4)}`; }
function displayDate(timestamp) { return new Intl.DateTimeFormat("ja-JP", { month: "short", day: "numeric" }).format(new Date(timestamp * 1000)); }
function imageFromEvent(event) {
  const tagged = event.tags?.filter((tag) => tag[0] === "imeta").flatMap((tag) => tag.slice(1).filter((part) => part.startsWith("url ")).map((part) => part.slice(4)))[0];
  if (tagged && /^https?:\/\//i.test(tagged)) return tagged;
  return event.content.match(/https?:\/\/[^\s<>"']+\.(?:jpe?g|png|gif|webp|avif)(?:\?[^\s<>"']*)?/i)?.[0]?.replace(/[),.]+$/, "") ?? null;
}
function cleanContent(content, imageUrl) {
  let text = imageUrl ? content.replaceAll(imageUrl, "") : content;
  return text.replace(/https?:\/\/[^\s<>"']+/g, (url) => /\.(?:jpe?g|png|gif|webp|avif)(?:\?|$)/i.test(url) ? "" : url).trim();
}
function tagValues(event) { return (event.tags ?? []).filter((tag) => tag[0] === "t").map((tag) => tag[1]).filter(Boolean); }
function makeCard(event) {
  const imageUrl = imageFromEvent(event);
  if (!imageUrl) return null;
  const card = document.createElement("article");
  card.className = "note-card";
  const photo = document.createElement("div"); photo.className = "photo-wrap";
  const image = document.createElement("img"); image.src = imageUrl; image.alt = "投稿された写真"; image.loading = "lazy"; image.referrerPolicy = "no-referrer";
  image.addEventListener("error", () => { const failed = document.createElement("div"); failed.className = "broken-image"; failed.textContent = "IMAGE NOT AVAILABLE"; photo.replaceChildren(failed); }, { once: true });
  photo.append(image);
  const body = document.createElement("div"); body.className = "note-content";
  const author = document.createElement("div"); author.className = "author-row";
  const avatar = document.createElement("div"); avatar.className = "avatar author-fallback"; avatar.textContent = "N"; avatar.setAttribute("aria-hidden", "true");
  const meta = document.createElement("div"); meta.className = "author-meta";
  const name = document.createElement("span"); name.className = "author-name"; name.textContent = profiles.get(event.pubkey)?.name || shortId(event.pubkey);
  const id = document.createElement("span"); id.className = "author-id"; id.textContent = `ID ${shortId(event.pubkey)}`;
  meta.append(name, id);
  const date = document.createElement("time"); date.className = "post-time"; date.dateTime = new Date(event.created_at * 1000).toISOString(); date.textContent = displayDate(event.created_at);
  author.append(avatar, meta, date);
  const note = document.createElement("p"); note.className = "note-text"; note.textContent = cleanContent(event.content, imageUrl) || "写真を一枚。";
  const tags = document.createElement("div"); tags.className = "note-tags";
  for (const value of tagValues(event)) { const chip = document.createElement("span"); chip.className = "note-tag"; chip.textContent = `#${value}`; tags.append(chip); }
  const link = document.createElement("a"); link.className = "event-link"; link.href = `https://njump.me/${event.id}`; link.target = "_blank"; link.rel = "noopener noreferrer"; link.textContent = "NOSTRで見る ↗";
  body.append(author, note, tags, link); card.append(photo, body); return card;
}
function renderFeed() {
  const sorted = [...events.values()].sort((a, b) => b.created_at - a.created_at).slice(0, MAX_EVENTS);
  feed.replaceChildren(...sorted.map(makeCard).filter(Boolean));
  const count = feed.childElementCount;
  feedCount.textContent = `${String(count).padStart(2, "0")} NOTES`;
  emptyState.hidden = !ended || count > 0;
}
function connectRelays() {
  const generation = ++relayGeneration;
  for (const socket of relaySockets) socket.close();
  relaySockets.clear();
  ended = false;
  relayStates.clear();
  RELAYS.forEach((relay) => relayStates.set(relay, "connecting"));
  renderRelayStatus();
  window.clearTimeout(loadDeadline);
  loadDeadline = window.setTimeout(() => {
    if (generation !== relayGeneration) return;
    ended = true;
    renderFeed();
  }, 8000);
  for (const relay of RELAYS) {
    try {
      const socket = new WebSocket(relay);
      relaySockets.add(socket);
      const subId = `hitohira-${Math.random().toString(36).slice(2, 9)}`;
      socket.addEventListener("open", () => {
        if (generation !== relayGeneration) return;
        relayStates.set(relay, "connected");
        renderRelayStatus();
        const filter = { kinds: [1], "#t": selectedTag === "すべて" ? DEFAULT_TAGS : [selectedTag], limit: 50 };
        socket.send(JSON.stringify(["REQ", subId, filter]));
      });
      socket.addEventListener("message", (message) => {
        if (generation !== relayGeneration) return;
        let payload; try { payload = JSON.parse(message.data); } catch { return; }
        if (payload[0] === "EVENT" && payload[2]?.kind === 0 && payload[2]?.pubkey) {
          try {
            const metadata = JSON.parse(payload[2].content);
            profiles.set(payload[2].pubkey, { name: metadata.display_name || metadata.name || shortId(payload[2].pubkey) });
            renderFeed();
          } catch { /* Ignore malformed profile metadata. */ }
          return;
        }
        if (payload[0] === "EVENT" && payload[2]?.id && payload[2]?.pubkey) {
          const event = payload[2];
          const allowedTags = selectedTag === "すべて" ? DEFAULT_TAGS : [selectedTag];
          if (!tagValues(event).some((tag) => allowedTags.includes(tag)) || !imageFromEvent(event)) return;
          events.set(event.id, event); renderFeed();
          if (!profiles.has(event.pubkey) && !profileLookups.has(event.pubkey)) {
            profileLookups.add(event.pubkey);
            socket.send(JSON.stringify(["REQ", `${subId}-profile-${event.pubkey.slice(0, 8)}`, { kinds: [0], authors: [event.pubkey], limit: 1 }]));
          }
        }
        if (payload[0] === "EOSE") { ended = true; window.clearTimeout(loadDeadline); renderFeed(); }
      });
      socket.addEventListener("error", () => socket.close());
      socket.addEventListener("close", () => {
        if (generation !== relayGeneration) return;
        if (relayStates.get(relay) === "connected" || relayStates.get(relay) === "connecting") {
          relayStates.set(relay, "未接続");
          renderRelayStatus();
        }
      });
    } catch {
      relayStates.set(relay, "未接続");
      renderRelayStatus();
    }
  }
}
document.querySelector("#open-compose").addEventListener("click", () => { formMessage.textContent = ""; dialog.showModal(); });
document.querySelector("#close-compose").addEventListener("click", () => dialog.close());
dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); });
document.querySelector("#refresh-feed").addEventListener("click", () => connectRelays());
document.querySelector("#logout-button").addEventListener("click", () => {
  document.dispatchEvent(new Event("nlLogout"));
  localStorage.removeItem("hitohira:pubkey");
  window.location.replace("/about.html");
});
document.addEventListener("nlAuth", async (event) => {
  if (event.detail?.type === "logout") {
    localStorage.removeItem("hitohira:pubkey");
    window.location.replace("/about.html");
    return;
  }
  if (event.detail?.type === "login" || event.detail?.type === "signup") {
    try {
      const pubkey = await window.nostr.getPublicKey();
      if (/^[0-9a-f]{64}$/i.test(pubkey)) localStorage.setItem("hitohira:pubkey", pubkey);
    } catch { /* Keep the current account if a switch was cancelled. */ }
  }
});
const noteInput = document.querySelector("#note-text");
noteInput.addEventListener("input", () => { document.querySelector("#char-count").textContent = `${noteInput.value.length} / 280`; });
document.querySelector("#compose-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const signer = window.nostr;
  if (!signer?.getPublicKey || !signer?.signEvent) { formMessage.textContent = "NIP-07対応のNostr拡張をインストールして、もう一度お試しください。"; return; }
  const imageUrl = document.querySelector("#image-url").value.trim(); const text = noteInput.value.trim();
  if (!/^https?:\/\//i.test(imageUrl) || !text) return;
  const button = document.querySelector("#publish-button"); button.disabled = true; button.textContent = "署名しています…";
  formMessage.className = "form-message"; formMessage.textContent = "拡張機能で署名を確認してください。";
  try {
    const pubkey = await signer.getPublicKey();
    const draft = { kind: 1, created_at: Math.floor(Date.now() / 1000), tags: [["t", "ひとこと"], ["t", "一言"], ["imeta", `url ${imageUrl}`, "m image/jpeg"]], content: `${text}\n${imageUrl}`, pubkey };
    const signed = await signer.signEvent(draft);
    const outcomes = await Promise.allSettled(RELAYS.map((relay) => publishToRelay(relay, signed)));
    if (!outcomes.some((result) => result.status === "fulfilled" && result.value)) throw new Error("どのリレーにも投稿できませんでした。");
    formMessage.className = "form-message success"; formMessage.textContent = "投稿しました。タイムラインに反映されるまで少し時間がかかることがあります。";
    document.querySelector("#image-url").value = ""; noteInput.value = ""; document.querySelector("#char-count").textContent = "0 / 280"; document.querySelector("#account-hint").textContent = `投稿者 ${shortId(pubkey)}`;
    window.setTimeout(() => { dialog.close(); connectRelays(); }, 1200);
  } catch (error) { formMessage.textContent = error?.message || "投稿できませんでした。署名を許可したか確認してください。"; }
  finally { button.disabled = false; button.innerHTML = 'Nostrに投稿 <span>↗</span>'; }
});
function publishToRelay(url, event) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url); const timeout = window.setTimeout(() => { socket.close(); reject(new Error("timeout")); }, 7000);
    socket.addEventListener("open", () => socket.send(JSON.stringify(["EVENT", event])));
    socket.addEventListener("message", (message) => {
      let payload; try { payload = JSON.parse(message.data); } catch { return; }
      if (payload[0] !== "OK" || payload[1] !== event.id) return;
      window.clearTimeout(timeout); socket.close(); payload[2] ? resolve(true) : reject(new Error(payload[3] || "rejected"));
    });
    socket.addEventListener("error", () => { window.clearTimeout(timeout); reject(new Error("connection failed")); });
  });
}
async function startTimeline() {
  try {
    const savedPubkey = localStorage.getItem("hitohira:pubkey");
    if (!savedPubkey || !window.nostr?.getPublicKey) throw new Error("No active Nostr session");
    const activePubkey = await window.nostr.getPublicKey();
    if (!/^[0-9a-f]{64}$/i.test(activePubkey)) throw new Error("Invalid Nostr public key");
    if (activePubkey !== savedPubkey) localStorage.setItem("hitohira:pubkey", activePubkey);
    document.body.classList.remove("auth-pending");
    renderTags();
    connectRelays();
  } catch {
    window.location.replace("/about.html");
  }
}
startTimeline();
