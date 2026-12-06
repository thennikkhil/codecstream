import { Resend } from "resend";
import { env } from "./env";

const resend = env.RESEND_API_KEY ? new Resend(env.RESEND_API_KEY) : null;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Never throws. Local development can log links; production requires configured email delivery. */
export async function sendEmail(o: { to: string; subject: string; heading: string; body: string; button: string; url: string }) {
  if (!resend) {
    if (process.env.NODE_ENV === "production") {
      console.error("email not sent: Resend is not configured");
      return;
    }
    console.log(`[email not configured] to=${o.to} subject="${o.subject}" link=${o.url}`);
    return;
  }
  const html = `<div style="font-family:system-ui,sans-serif;max-width:480px;margin:0 auto;color:#0B1022">
<h2 style="font-weight:600">${esc(o.heading)}</h2><p style="color:#4A5874;line-height:1.5">${esc(o.body)}</p>
<p><a href="${esc(o.url)}" style="display:inline-block;background:#0B1022;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">${esc(o.button)}</a></p>
<p style="color:#6b7280;font-size:12px">If the button does not work, paste this link into your browser:<br>${esc(o.url)}</p></div>`;
  try {
    const { error } = await resend.emails.send({ from: env.EMAIL_FROM, to: o.to, subject: o.subject, html });
    if (error) console.error("resend error:", error.message);
  } catch (e) {
    console.error("resend failed:", e instanceof Error ? e.message : e);
  }
}
