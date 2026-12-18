export function getGmailMessageUrl(externalId, accountEmail = null) {
  if (!externalId) return null;
  const email = (
    accountEmail ||
    import.meta.env.VITE_GMAIL_ACCOUNT_EMAIL ||
    ""
  ).trim();
  if (!email) return null;
  return `https://mail.google.com/mail/u/?authuser=${encodeURIComponent(
    email
  )}#all/${encodeURIComponent(externalId)}`;
}

export function getMessageUrl(msg, accountEmail = null) {
  if (msg?.platform === "gmail" && msg?.external_id) {
    return getGmailMessageUrl(msg.external_id, accountEmail);
  }
  return null;
}
