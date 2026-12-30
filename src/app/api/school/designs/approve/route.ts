// ─────────────────────────────────────────────────────────────
// POST /api/school/designs/approve — the parent's "yes" to a proof, recorded.
//
// Body: { token, revision }. The token proves this browser holds the design; the
// revision names the exact, immutable proof it saw. The approval is written ONCE
// on that revision with the wording version and who/when (store.approveRevision),
// and checkout will not start on a revision without one — nor will production
// send one (lib/order/fulfill-school).
// ─────────────────────────────────────────────────────────────

import { NextResponse } from "next/server";
import { approveRevision } from "@/lib/school-designs/store";
import { currentLivePilot,isPilotDesign } from "@/lib/live-pilot/store";
import { enabled as livePilotEnabled, PILOT_SCHOOL } from "@/lib/live-pilot/policy";
import { getRevisionByToken } from "@/lib/school-designs/store";
import { PROOF_APPROVAL_VERSION, PILOT_PROOF_APPROVAL_VERSION } from "@/content/proof-approval";

export const runtime = "nodejs";

export async function POST(request: Request): Promise<NextResponse> {
  let body: { token?: unknown; revision?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid request." }, { status: 400 });
  }
  const token = typeof body.token === "string" ? body.token : "";
  const n = typeof body.revision === "number" ? body.revision : NaN;
  const pilot = livePilotEnabled();
  const rev=await getRevisionByToken(token,n);
  const invite=pilot?await currentLivePilot():null;
  if(pilot&&(!invite||rev?.school!==PILOT_SCHOOL||!await isPilotDesign(rev.designId,invite.id,n)))return NextResponse.json({ok:false,error:"Controlled test proof unavailable."},{status:409});
  if(!pilot&&rev&&await isPilotDesign(rev.designId))return NextResponse.json({ok:false,error:"Test designs cannot be released."},{status:409});
  const version=pilot?PILOT_PROOF_APPROVAL_VERSION:PROOF_APPROVAL_VERSION;
  const approved = await approveRevision(token, n, {
    wordingVersion: version,
    ip: request.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? null,
    userAgent: request.headers.get("user-agent"),
  });
  if (approved?.approval?.wordingVersion!==version) {
    return NextResponse.json({ ok: false, error: "We couldn't record your approval. Please try again." }, { status: 404 });
  }
  return NextResponse.json(
    { ok: true, code: approved.code, revision: approved.n, approvedAt: approved.approval.at },
    { status: 200 },
  );
}
