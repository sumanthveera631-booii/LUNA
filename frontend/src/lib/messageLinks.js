export function getGmailMessageUrl(externalId, accountEmail) {
  const email = (accountEmail || "").trim();
  if (!externalId || !email) return null;
  return `https://mail.google.com/mail/u/?authuser=${encodeURIComponent(
    email
  )}#all/${encodeURIComponent(externalId)}`;
}

export function getMessageUrl(msg, accountEmail) {
  if (msg?.platform === "gmail" && msg?.external_id) {
    return getGmailMessageUrl(msg.external_id, accountEmail);
  }
  if (msg?.platform === "telegram") {
    const handle = String(msg?.sender_handle || "").trim().replace(/^@+/, "");
    if (handle && !/^-?\d+$/.test(handle)) {
      return `https://t.me/${encodeURIComponent(handle)}`;
    }
  }
  return null;
}
