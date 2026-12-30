import {designHasUploadedArt} from "@/lib/order/artwork-rights";
// ─────────────────────────────────────────────────────────────
// POST /api/school/designs/save — save a design WITHOUT telling anyone.
//
// The Buy path's first step: the design becomes a revision (checked and stored by
// lib/school-designs/submission, exactly as a Send is), and the answer carries
// what the proof sheet and checkout need — the revision and the token that
// proves this browser may approve it. No email goes anywhere; Stripe collects
// the parent's contact at checkout. Unchanged content reuses its revision.
// ─────────────────────────────────────────────────────────────

import { enabled as livePilotEnabled,PILOT_SCHOOL } from "@/lib/live-pilot/policy";
import { currentLivePilot,isPilotDesign,tagPilotDesign } from "@/lib/live-pilot/store";
import { NextResponse } from "next/server";
import { checkSubmission, saveSubmission } from "@/lib/school-designs/submission";

export const runtime = "nodejs";

export async function POST(request: Request): Promise<NextResponse> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ ok: false, error: "Invalid request." }, { status: 400 });
  }
  const pilot=livePilotEnabled();
  const invite=pilot?await currentLivePilot():null;
  const checked = checkSubmission(body,!!invite);
  if (!checked.ok) return NextResponse.json(checked.body, { status: checked.status });
  if (!checked.value.design) {
    return NextResponse.json({ ok: false, error: "Missing design." }, { status: 400 });
  }
  if(pilot&&(!invite||checked.value.schoolSlug!==PILOT_SCHOOL||checked.value.artUploaded||checked.value.originals.length>0||designHasUploadedArt(checked.value.design as Parameters<typeof designHasUploadedArt>[0])||/marquette|data:image\/|mark:/i.test(JSON.stringify(checked.value.design))))return NextResponse.json({ok:false,error:"Controlled test save unavailable."},{status:409});
  if(!pilot&&checked.value.link&&await isPilotDesign(checked.value.link.id))return NextResponse.json({ok:false,error:"Test designs cannot be released."},{status:409});
  const submission=pilot?{...checked.value,link:null,student:null,studentRef:null,track:null}:checked.value;
  const saved = await saveSubmission(submission, null);
  if (!saved) {
    return NextResponse.json({ ok: false, error: "We couldn't save your design right now. Please try again." }, { status: 503 });
  }
  if(invite)await tagPilotDesign(invite.id,saved.ref.id,saved.ref.revision);
  return NextResponse.json({ ok: true, saved: saved.out }, { status: 200 });
}
