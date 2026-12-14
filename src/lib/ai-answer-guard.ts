// Checks an AI answer before the user sees it, whichever model wrote it.
//
// Some models write a button request as JSON text instead of calling the
// propose_action tool, then say "I've added a button below" when there is
// none. This turns such JSON into a real proposal (through the normal
// propose_action checks, so permissions still apply) and removes it from the
// text. If there is still no real button, sentences claiming one are removed.

type Propose = (args: Record<string, unknown>) => Promise<unknown>;

const FENCED = /```(?:json)?\s*(\{[\s\S]*?\})\s*```/g;

function looksLikeProposal(o: any): boolean {
  if (!o || typeof o !== "object") return false;
  if (o.type === "open_page" && typeof o.path === "string") return true;
  return typeof o.kind === "string" && typeof o.id === "string" && typeof o.to_state === "string";
}

/** Bare {...} objects that mention to_state or open_page, outside code fences. */
function bareObjects(text: string): string[] {
  const found: string[] = [];
  for (let i = text.indexOf("{"); i !== -1; i = text.indexOf("{", i + 1)) {
    let depth = 0;
    for (let j = i; j < text.length; j++) {
      if (text[j] === "{") depth++;
      else if (text[j] === "}" && --depth === 0) {
        const chunk = text.slice(i, j + 1);
        if (/"to_state"|"open_page"/.test(chunk)) found.push(chunk);
        i = j;
        break;
      }
    }
  }
  return found;
}

const BUTTON_CLAIM = /\b(added|created|placed|included|provided)\b[^\n.]*\bbuttons?\b|\bbuttons?\b[^\n.]*\b(below|above|available)\b|\bclick (the )?(confirm|approve)\b[^\n.]*\bbelow\b/i;

export async function guardAnswer(text: string, propose: Propose, actionCount: () => number): Promise<string> {
  let out = text;

  const candidates: { raw: string; json: string }[] = [];
  for (const m of out.matchAll(FENCED)) candidates.push({ raw: m[0], json: m[1] });
  for (const chunk of bareObjects(out.replace(FENCED, ""))) candidates.push({ raw: chunk, json: chunk });

  for (const c of candidates) {
    let obj: any;
    try { obj = JSON.parse(c.json); } catch { continue; }
    const args = obj?.arguments && typeof obj.arguments === "object" ? obj.arguments : obj;
    if (!looksLikeProposal(args)) continue;
    if (!args.type) args.type = args.path ? "open_page" : "workflow";
    try { await propose(args); } catch { /* refused or invalid: just drop the text */ }
    out = out.replace(c.raw, "");
  }

  if (actionCount() === 0) {
    out = out.split("\n").filter((line) => !BUTTON_CLAIM.test(line)).join("\n");
  }
  return out.replace(/\n{3,}/g, "\n\n").trim();
}
