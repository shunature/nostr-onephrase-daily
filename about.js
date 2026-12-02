async function saveAuthenticatedAccount() {
  try {
    const pubkey = await window.nostr?.getPublicKey?.();
    if (!/^[0-9a-f]{64}$/i.test(pubkey || "")) return;
    localStorage.setItem("hitohira:pubkey", pubkey);
    window.location.assign("/index.html");
  } catch { /* Keep the about page open if login was cancelled. */ }
}

document.addEventListener("nlAuth", (event) => {
  if (event.detail?.type === "login" || event.detail?.type === "signup") saveAuthenticatedAccount();
});
