"use client";

// ─── SCHOOL / FUNDRAISING BUILDER — a FORK of the live builder ───────────────
//
// This is the REAL builder, not a mock. It reuses the actual interactive pieces
// verbatim — the drag-and-drop engine (DndProvider), the frame canvas that renders
// the real license plate + tile rails + WINGS (the one-tile-wide draggable side
// panels), the tile palette, and the text-bar editor. The ONLY differences from
// `/build` are: it seeds a SCHOOL frame config (wings on → wide side panels) and it
// drops the storefront header + Stripe order flow.
//
// STORE NOTE: it owns an ISOLATED design store (its own `createDesignStore`
// instance + its own persist key), so nothing it does can reach /build's design.

import Image from "next/image";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  BANNER_LINES,
  BUYERS,
  DEFAULT_BUYER,
  bannerTagline,
  BANNER_NAME_MAX_CHARS,
  getBuyer,
  yearsFor,
  type BannerLineId,
  type BuyerId,
} from "@/data/frame-buyers";
import { SCHOOL_CHECKOUT_OPEN } from "@/config/offers";
import type { SchoolCheckoutAccess } from "@/lib/school-checkout-access";
import { presetsFor, presetBlurb, getPreset, layPreset as layPresetOn, SCHOOL_PRESETS, type SchoolPreset } from "@/data/school-presets";
import { schoolVariant, type SchoolVariantId } from "@/data/school-variants";
import { schoolStoreOptions } from "@/data/school-store";
import { NOTHING_PRINTS_UNTIL_YES } from "@/content/msf-pages";
import "./school-builder-flow.css";
import { SendDesignSheet } from "./SendDesignSheet";
import type { OrderContact } from "@/lib/order/order-contact";
import {
  useDesignStore,
  useDesignStoreApi,
  DesignStoreProvider,
  createDesignStore,
  onPersistQuotaExceeded,
  loadableDesignOf,
  type LoadableDesign,
} from "@/stores/design-store";
import { readDesignLink, readStudentRef, tokenFromHash, writeDesignLink, writeStudentRef } from "@/lib/school-designs/link-memory";
import { adoptPlacement, beacon, trackFor } from "@/lib/school-designs/track-client";
import { collectFullResIds } from "@/lib/school-designs/full-res-ids";
import { designLettering } from "@/lib/school-designs/lettering";
import { getFullRes, putFullRes } from "@/lib/utils/image-store";
import { OpenSavedDesignPrompt, SavedDesignBanner, type SavedDesignInfo } from "./SavedDesignBanners";
import { ProofSheet } from "./ProofSheet";
import { composeSchoolFrame, composeSchoolPanels, schoolDesignOf } from "@/lib/utils/compose-school-frame";
import { makeZip, dataUrlToBytes, type ZipEntry } from "@/lib/utils/zip";
import { buildPanelPartsList } from "@/lib/order/parts-list";
import { DndProvider } from "./DndProvider";
import { FrameCanvas, type FrameCanvasHandle } from "@/components/frame/FrameCanvas";
import { TilePalette } from "@/components/tiles/TilePalette";
import { SCHOOL_SURFACED_SET_IDS, getPiece } from "@/data/sets";
import { kitMarkIds, kitMarkPieces } from "@/data/sets/school-marks";
import { FrameColorPicker } from "./FrameColorPicker";
import { SectionEditor } from "./SectionEditor";
import { UploadPhotoButton } from "./UploadPhotoButton";
import { UploadRightsGate } from "./UploadRightsGate";
import { designHasUploadedArt, isCurrentAttestation } from "@/lib/order/artwork-rights";
import { SchoolBrandImport } from "./SchoolBrandImport";
import { SnappetRecropModal } from "./SnappetRecropModal";
import { SnappetSizeControl } from "./SnappetSizeControl";
import { ArmedBanner } from "@/components/tiles/ArmedBanner";
import { usePaletteStore } from "@/stores/palette-store";
import { StateSelector } from "@/components/frame/StateSelector";
import { plateDesigns } from "@/data/plates";
import {
  SCHOOL_FRAME_CONFIG,
  getRenderHeightInches,
  getTotalWidthInches,
} from "@/lib/constants/frame";
import { bannerTypeable, fitAtWord, writePersonOnBanner } from "@/lib/utils/school-banner";
import { ACTIVITIES, ACTIVITY_GROUPS, activityOnFrame } from "@/data/activities";
import { KIT_BOTTOM_TAGLINE, schoolPlatePhoto, type SchoolKit } from "@/data/school-kits";
import type { BannerPreview } from "@/lib/types";
import type { SnappetPreview } from "@/lib/utils/snappet";

/** The school builder's own persist key — its design never touches /build's. */
export const SCHOOL_PERSIST_KEY = "festive-frames-school-v1";

/**
 * Does this browser already hold a design under `key`? Read from the blob, not the
 * store: a seeded first visit and a restored design look identical in the store.
 *
 * The key MUST be the one the store persists under. This used to read the bare
 * SCHOOL_PERSIST_KEY while every /s/<slug> store persists under
 * `<key>:<variant>:<slug>`, so "We restored your last design" never appeared on a
 * parent's builder.
 */
function hasSavedDesign(key: string): boolean {
  try {
    return localStorage.getItem(key) != null;
  } catch {
    return false;
  }
}

/**
 * Vertical room the page chrome needs above and below the pinned frame — the header,
 * the restore banner, and enough air that the frame does not sit flush against the
 * window edges.
 *
 * It caps the STAGE's width (the frame is aspect-locked and sized from its width), so
 * the whole frame stays inside the viewport when it pins instead of hanging its bottom
 * off-screen. Deliberately generous: over-reserving shrinks the frame slightly, while
 * under-reserving hides part of the product.
 */
const STAGE_VIEWPORT_RESERVE_PX = 190;

/**
 * The share of that room the frame keeps WHILE A SECTION EDITOR IS OPEN.
 *
 * With an editor open the two of them cannot both be full size on a SHORT window —
 * a full-height frame plus a full-height editor is more than the viewport holds, and
 * something has to give. Every earlier attempt let the frame win and pushed the
 * editor off the bottom, which is the overlap this float was torn out for. So the
 * frame yields instead.
 *
 * It yields far LESS than it used to (0.62). At that depth the product visibly
 * jumped every time a tile or a panel was selected, which reads as the page
 * breaking rather than as making room — the frame is the thing being sold and it
 * should not lurch. Three changes together fix it: a gentler share, a transition
 * so the change is a move rather than a jump, and a height gate in CSS so on a
 * tall window the frame does not move at all.
 */
const STAGE_EDITING_SHARE = 0.82;

/**
 * The one icon this file needs, drawn to the house spec for the re-skin: 24x24
 * viewBox, no fill, 1.5 stroke, round caps and joins, rendered at 16px and
 * inheriting `currentColor` so it works in every button tier without a variant.
 * It replaces a ⬇ character, which rendered at a different weight from the
 * surrounding type in every font on every platform.
 */
function DownloadIcon() {
  return (
    <svg
      aria-hidden
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M12 3.5v11M12 14.5l-4-4M12 14.5l4-4M4 19.5h16" />
    </svg>
  );
}

/** A Blob as a data URL — how an uploaded original travels in a JSON body. */
function blobDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

/**
 * The print-resolution ORIGINALS of every uploaded photo this design uses, from
 * this device's IndexedDB — sent with the design so it survives on another device.
 * A photo whose original this device does not hold (IndexedDB was unavailable at
 * upload) is simply absent; print then falls back to its preview, as it always has.
 */
async function originalsOf(design: unknown): Promise<{ fullResId: string; dataUrl: string }[]> {
  const out: { fullResId: string; dataUrl: string }[] = [];
  for (const fullResId of collectFullResIds(design)) {
    try {
      const blob = await getFullRes(fullResId);
      if (blob && /^image\/(png|jpeg)$/.test(blob.type)) out.push({ fullResId, dataUrl: await blobDataUrl(blob) });
    } catch {
      // Unreadable here: the preview still prints.
    }
  }
  return out;
}

/** What the server says it saved (lib/school-designs/submission `SavedOut`). */
interface SavedOut {
  id: string;
  token: string;
  code: string;
  revision: number;
  url: string | null;
  /** Set when this save created the design's student — kept by this browser. */
  studentRef?: { id: string; token: string } | null;
}

export function SchoolDesigner({
  kit,
  hero,
  // The start-from-a-design layouts for THIS frame, anchored on its own grid.
  // Handed in by the variant (see data/school-variants) rather than inferred from
  // the config: the flush frame has a keystone like the slim one and a different
  // grid from both, so "has a bottomTab" could not tell them apart.
  presets = SCHOOL_PRESETS,
  brandScan,
  operatorTools = false,
  persistKey = SCHOOL_PERSIST_KEY,
  variant,
  offerLinkEmail = false,
  productionSendPaused=false,
  checkout = SCHOOL_CHECKOUT_OPEN ? "open" : "closed",
}: {
  kit?: SchoolKit;
  hero?: React.ReactNode;
  presets?: SchoolPreset[];
  /** Which frame this is — recorded on every saved revision (the geometry its
   *  print files were drawn on). */
  variant?: SchoolVariantId;
  /** Offer "Email me a link" on the send sheet. The page decides, from the
   *  server's own config (`designLinkEmailAvailable`). */
  offerLinkEmail?: boolean;
  /** Who may Buy — the server's answer (lib/school-checkout-access). "staff" is a
   *  signed-in staff test on a parked checkout; the button says so. Absent = the
   *  public switch, so the lab routes behave as they always have. */
  productionSendPaused?: boolean;
  checkout?: SchoolCheckoutAccess;
  /** Show the website scanner FOR THIS SCHOOL — see the mount below. */
  brandScan?: { slug: string; heading?: string; blurb?: React.ReactNode };
  /**
   * The production print-file export. An OPERATOR tool: it renders and downloads
   * the four panel PNGs as a zip. On a parent's builder it was one tap from the
   * front door, styled as if disabled while working perfectly, and handed a phone
   * a zip nobody asked for. Only the /lab routes pass this; a parent's design
   * reaches production through "Send my design", which carries the same files.
   */
  operatorTools?: boolean;
  /** The key this design persists under — the store's own (see the wrapper
   *  below). Read to tell a restored design from a first visit. */
  persistKey?: string;
} = {}) {
  // Buy exists for parents once checkout opens, and for signed-in staff before.
  const buyOpen = checkout !== "closed";
  // This school's own crest/mascot badges. Memoised on the kit so the palette
  // isn't handed a fresh array on every render of a page that never changes kit.
  const kitMarks = useMemo(() => kitMarkPieces(kit), [kit]);
  const frameConfig = useDesignStore((s) => s.frameConfig);
  const slots = useDesignStore((s) => s.slots);
  const bottomBar = useDesignStore((s) => s.bottomBar);
  const qrCode = useDesignStore((s) => s.qrCode);
  const plateState = useDesignStore((s) => s.plateState);
  const setPlateState = useDesignStore((s) => s.setPlateState);
  const clearAll = useDesignStore((s) => s.clearAll);
  // Whether the section editor is on screen — it is what the pinned frame has to
  // make room for. See STAGE_EDITING_SHARE.
  const selectedSectionId = useDesignStore((s) => s.selectedSectionId);
  const editorOpen = selectedSectionId != null;
  // A tile is armed for tap-to-place: the phone's pinned status line says so.
  const armed = usePaletteStore((s) => s.selectedPieceId) != null;

  // The header's real height, so the phone's pinned frame sits exactly under it
  // whatever the header wraps to — measured, not a second copy of its padding.
  const headerRef = useRef<HTMLElement | null>(null);
  const [headerH, setHeaderH] = useState(0);
  useEffect(() => {
    const el = headerRef.current;
    if (!el) return;
    const measure = () => setHeaderH(el.offsetHeight);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // The phone's pinned frame, measured the same way, so anything scrolled to on a
  // phone lands BELOW it (`scroll-margin-top` in school-builder-flow.css) instead
  // of underneath it.
  const dockRef = useRef<HTMLDivElement | null>(null);
  const [dockH, setDockH] = useState(0);
  useEffect(() => {
    const el = dockRef.current;
    if (!el) return;
    const measure = () => setDockH(el.offsetHeight);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // The intake's height, for the desktop stage cap — see --ff-stage-full.
  const intakeRef = useRef<HTMLDivElement | null>(null);
  const [intakeH, setIntakeH] = useState(0);
  useEffect(() => {
    const el = intakeRef.current;
    if (!el) return;
    const measure = () => setIntakeH(window.matchMedia("(min-width: 1024px)").matches ? el.offsetHeight : 0);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Colours and plate: closed on a phone until asked for (always open on a
  // desktop, in CSS). One decision each, made once — not a screen of swatches
  // between the badges and Send.
  const [colorsOpen, setColorsOpen] = useState(false);

  // Tapping a banner on the frame opens its editor directly under the pinned
  // frame on a phone. When the tap came from further down the page — the parent
  // was in the badge tray — the editor would open above the fold, out of sight,
  // so bring it to her. Desktop has its own pane beside the frame and never moves.
  const editorRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!selectedSectionId) return;
    if (!window.matchMedia("(max-width: 1023px)").matches) return;
    const el = editorRef.current;
    if (!el) return;
    const top = el.getBoundingClientRect().top;
    const below = (headerRef.current?.offsetHeight ?? 0) + (dockRef.current?.offsetHeight ?? 0);
    // Already in view under the dock: leave the page where it is.
    if (top >= below - 1 && top < window.innerHeight - 120) return;
    el.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [selectedSectionId]);

  // The frame's fixed width:height. The pinned stage is capped by HEIGHT (it must
  // fit the window) but sized by WIDTH, so this is what converts one into the other.
  // Read from the live config rather than hard-coded, so a geometry change cannot
  // silently start clipping the frame.
  const frameAspect = getTotalWidthInches(frameConfig) / getRenderHeightInches(frameConfig);

  const canvasRef = useRef<FrameCanvasHandle>(null);
  const storeApi = useDesignStoreApi();
  const [overSlotId, setOverSlotId] = useState<string | null>(null);
  const [bannerPreview, setBannerPreview] = useState<BannerPreview | null>(null);
  // Multi-cell footprint preview — the tile-drag twin of `bannerPreview`, and held
  // here for the same reason: DndProvider computes it, FrameCanvas draws it, and
  // neither should own the other's state.
  const [snappetPreview, setSnappetPreview] = useState<SnappetPreview | null>(null);
  const [storageFull, setStorageFull] = useState(false);
  const [restoredDismissed, setRestoredDismissed] = useState(false);
  // The saved design (lib/school-designs): what the last Send stored, a link this
  // page was opened with that waits for "Open it", and the note once one opened.
  const [savedInfo, setSavedInfo] = useState<SavedDesignInfo | null>(null);
  const [pendingOpen, setPendingOpen] = useState<
    null | {
      token: string;
      id: string;
      code: string;
      design: LoadableDesign;
      originals: { fullResId: string; sha256: string }[];
    }
  >(null);
  const [openedCode, setOpenedCode] = useState<string | null>(null);
  const linkOpenRef = useRef(false);
  // "Make it theirs" intake — the about-ME moment. Three fields that seed the
  // design through the same store actions the editors use, so everything the
  // intake writes is ordinary, fully editable state.
  // There is no first-run tour any more. It was a sheet over the bottom half of
  // the first screen, on the one view where a parent should be looking at her
  // school's frame; its three steps are now the page's own section headings
  // (Start with a design / Make it theirs / Add badges / Send it to us), so the
  // instructions sit beside the controls they describe instead of in front of them.
  // WHO IS BUYING. The intake used to be third-person throughout, which assumed
  // a parent buying for a student — one real case out of several. See
  // data/frame-buyers.ts for why the wording, the year range and the tagline all
  // have to move together. Remembered, because an alum should not have to say so
  // twice.
  //
  // THE ANSWERS LIVE WITH THE DESIGN (`intake` in the store), not in component
  // state: a reload or a return visit used to restore the frame beside an empty
  // form, and the next tap wrote from the form's stale defaults. The device's
  // remembered buyer only answers for a design that has not said.
  const intake = useDesignStore((s) => s.intake);
  const setIntake = useDesignStore((s) => s.setIntake);
  const [deviceBuyer, setDeviceBuyer] = useState<BuyerId>(DEFAULT_BUYER);
  useEffect(() => {
    try {
      const saved = localStorage.getItem("msf-buyer");
      if (saved) setDeviceBuyer(getBuyer(saved).id);
    } catch {}
  }, []);
  const buyerId = getBuyer(intake?.buyerId ?? deviceBuyer).id;
  const buyer = getBuyer(buyerId);
  const chooseBuyer = (id: BuyerId) => {
    const next = getBuyer(id);
    // A year picked from one range is meaningless in another: 2029 is not an
    // alumni class and 1994 is not an upcoming one.
    const year = next.yearRange !== buyer.yearRange ? "" : kidYear;
    setIntake({ buyerId: id, year, line: null });
    // The tap puts the buyer's own line on the frame AT ONCE — PROUD PARENT,
    // PROUD GRANDPARENT, ALUMNI, FACULTY & STAFF. It used to change only the
    // form's labels, so "Who's it for?" looked like it did nothing (owner,
    // 2026-09-24). A line with nothing to say yet (Me, before a class year is
    // picked) puts the kit's own tagline back rather than leaving another
    // buyer's words on the frame.
    writePerson(storeApi.getState(), { tagline: defaultTagline(next, year) });
    try { localStorage.setItem("msf-buyer", id); } catch {}
    setDeviceBuyer(id);
  };
  /** What the banner says when the intake has nothing to put there: the buyer's
   *  own first line (PROUD PARENT), else the kit's tagline — never the last
   *  words somebody cleared out of a field. */
  const defaultTagline = (b: typeof buyer, year: string) =>
    bannerTagline(b.lines[0], { year: b.yearLabel ? year : undefined }) ||
    kit?.banners.tagline ||
    KIT_BOTTOM_TAGLINE;

  const savedAtLoadRef = useRef<boolean | null>(null);
  /** Whether this browser held a design when the page LOADED — read once, before
   *  anything on the page has written the blob. */
  const savedAtLoad = () => (savedAtLoadRef.current ??= hasSavedDesign(persistKey));

  // THE GRADUATE DESIGN IS WHERE A FIRST VISIT OPENS — see the arrival effect
  // below. It used to be a separate card with its own year and name fields that
  // had to be dismissed ("Or make it your own") before the builder's own intake
  // appeared: two forms asking the same questions, one hidden behind the other.
  // Now there is one intake, and Graduate is simply its first design, pre-picked.

  /** The class years a current student can have — the Graduate design's default. */
  const gradYears = yearsFor("upcoming");
  const activePreset = intake?.preset ?? null;
  const setActivePreset = (preset: string | null) => setIntake({ preset });
  // "What they do" was tapped before an activity was chosen. The tap cannot build
  // the frame yet (it will not guess an activity), so it waits: picking one in the
  // activity menu finishes the job. Without this the tap only focused a select,
  // which a phone does not even open, and the frame never changed.
  const [awaitingActivity, setAwaitingActivity] = useState(false);
  const kidName = intake?.name ?? "";
  const setKidName = (name: string) => setIntake({ name });
  const kidActivity = intake?.activity ?? "";
  const setKidActivity = (activity: string) => setIntake({ activity });
  // A design saved before the intake was persisted has no answers: read its
  // activity back off the badges once, so the menu and "What they do" agree with
  // the frame. NOT the badge a preset laid as the school's second mark — on a
  // one-mark school that is its signature sport, and reading it back told a parent
  // who never chose one that their student plays it.
  useEffect(() => {
    const s = storeApi.getState();
    if (s.intake || !savedAtLoad()) return;
    const alt = kitMarkIds(kit).alt;
    const found = activityOnFrame(
      Object.values(s.slots).map((t) => t?.pieceId).filter((id) => id !== alt),
    );
    if (found) s.setIntake({ activity: found });
    // `savedAtLoad` is fixed for the page's life (read once, cached in a ref).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeApi, kit]);
  const kidYear = intake?.year ?? "";
  const setKidYear = (year: string) => setIntake({ year });
  // Jersey (or chair, or roster) number. Belongs to the STUDENT alongside the year,
  // not to whichever design is picked, so it rides the tagline.
  const kidNumber = intake?.number ?? "";
  const setKidNumber = (number: string) => setIntake({ number });
  // THE BANNER LINE — "CLASS OF 2027", "SENIOR", "#12", "PROUD PARENT", or their
  // own words — one tap each. Null means the buyer's default (its first line),
  // and a choice the new buyer does not offer falls back to it too.
  const lineChoice = (intake?.line ?? null) as BannerLineId | null;
  const setLineChoice = (id: BannerLineId | null) => setIntake({ line: id });
  const lineText = intake?.lineText ?? "";
  const setLineText = (lineText: string) => setIntake({ lineText });
  const line: BannerLineId | null =
    lineChoice && buyer.lines.includes(lineChoice) ? lineChoice : (buyer.lines[0] ?? null);
  // The achievement lines this buyer is offered (a coach gets only the STATE two),
  // shown behind one chip that opens on the first of them.
  const achievements = buyer.lines.filter((id) => BANNER_LINES[id].achievement);
  const onAchievement = !!line && !!BANNER_LINES[line].achievement;
  /** The tagline the intake currently describes, with any field overridden — the
   *  ONE place the intake's fields become words on the banner. */
  const taglineNow = (
    over: { line?: BannerLineId | null; year?: string; number?: string; text?: string } = {},
  ) => {
    const id = over.line !== undefined ? over.line : line;
    return bannerTagline(id, {
      year: buyer.yearLabel ? (over.year ?? kidYear) : undefined,
      // Only a line that ASKS for a number prints one: a number typed under "#12"
      // and then left behind by tapping "Senior" must not ride along unseen.
      number: id && BANNER_LINES[id].asks === "number" ? (over.number ?? kidNumber).trim() : undefined,
      text: over.text ?? lineText,
    });
  };

  // Welcome-band chips deep-link presets via #preset=<pieceId>. On a tap: lay the
  // frame's own activity design (or the school design for a "generic" chip),
  // preselect the activity, and show the frame it built.
  //
  // It used to place a hard-coded list of slot ids from the retired 14 x 8 grid
  // at a hard-coded 2x2, so on the flush frame most ids did not exist and were
  // silently dropped: a lopsided frame with the parent's activity nowhere on it.
  // The preset is computed against the variant's own grid, and placement asks
  // the square rule for every span.
  //
  // THE HASH IS CONSUMED. It used to stay in the URL, so every reload — a phone
  // reopening an evicted tab, Safari restoring one, back/forward — laid the chip
  // again over the saved design and silently wiped the parent's edits and
  // photos. And because the hash never changed, tapping the same chip a second
  // time fired no hashchange and did nothing. Clearing it fixes both: a reload
  // has nothing to replay, and the next tap on any chip is a real change.
  //
  // A chip changes the BADGES; the banner line stays the parent's. Laying a
  // preset replaces badges only, and the intake's line (when it has one) is
  // written through the same `writePerson` + `taglineNow` every other preset
  // uses. After a reload the intake is empty and writes nothing, so a restored
  // design keeps its own line.
  const applyChipRef = useRef<(pieceId: string) => void>(() => {});
  useEffect(() => {
    applyChipRef.current = (pieceId) => {
      const generic = pieceId === "generic";
      const preset = getPreset(generic ? "school" : "athlete", presets);
      if (preset) {
        layPreset(preset, generic ? null : pieceId);
        writePerson(storeApi.getState(), { name: kidName, tagline: taglineNow() });
        setActivePreset(preset.id);
        setAwaitingActivity(false);
      }
      if (!generic) setKidActivity(pieceId);
      // Show the FRAME the tap just built. It used to focus the name field, which
      // on a phone threw the keyboard over the very frame the chip had built — and
      // the name is optional now.
      document
        .querySelector<HTMLElement>(".ff-stage")
        ?.scrollIntoView({ behavior: "smooth", block: "center" });
    };
  });
  // ARRIVAL: a browser holding no design opens on the Graduate design, this
  // year's class on the banner. It runs BEFORE the hash effect below (effects run
  // in order), so a chip link that arrives with the page still wins: that parent
  // asked for an activity. Never over a restored design — a phone reopening an
  // evicted tab must get back the frame it left, not a fresh graduate one.
  useEffect(() => {
    if (savedAtLoad()) return;
    const preset = getPreset("graduate", presets);
    if (!preset) return;
    const year = String(gradYears[0]);
    layPreset(preset, null);
    setIntake({ year, preset: preset.id });
    writePerson(storeApi.getState(), { tagline: taglineNow({ year }) });
    // The frame the visitor ARRIVES at is where Undo stops. Undo used to walk back
    // past it to the kit's hidden seed frame, which nobody ever saw.
    storeApi.getState().resetHistory();
    // Mount only; `savedAtLoad` is fixed for the page's life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const fromHash = (arriving: boolean) => {
      const m = /#preset=([^&]+)/.exec(window.location.hash);
      if (!m) return;
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
      // A hash present on ARRIVAL came from outside the page (an old link, a
      // restored tab from before the hash was consumed). It may lay a frame on a
      // first visit, never over a design this browser already holds.
      if (arriving && savedAtLoad()) return;
      applyChipRef.current(decodeURIComponent(m[1]));
    };
    fromHash(true);
    const onHashChange = () => fromHash(false);
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
    // Mount only: `savedAtLoad` is fixed for the page's life, and the applier is
    // read through its ref so the listener always runs the current one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // THE FUNNEL (lib/school-designs/funnel): adopt the QR placement from `?via=`,
  // count this visit as "opened", and the first tap or keypress as "engaged".
  // Anonymous; one tiny beacon each; never in the way of the page.
  useEffect(() => {
    const school = kit?.slug;
    if (!school) return;
    adoptPlacement(school);
    beacon("open", school);
    const engage = () => {
      beacon("engage", school);
      window.removeEventListener("pointerdown", engage);
      window.removeEventListener("keydown", engage);
    };
    window.addEventListener("pointerdown", engage, { passive: true });
    window.addEventListener("keydown", engage);
    return () => {
      window.removeEventListener("pointerdown", engage);
      window.removeEventListener("keydown", engage);
    };
    // Once per page view, for the school this page is.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A SAVED DESIGN'S LINK: `/s/<slug>#d=<token>`. The token is in the fragment so
  // no server ever logs it; it is lifted out of the address bar at once, so it is
  // not left on screen or re-offered by a reload. The ref makes this run once even
  // when React mounts effects twice in development.
  //
  // It replaces the design on this device, so it ASKS when this device already
  // holds one (`savedAtLoad`) and opens directly when it doesn't.
  const openSaved = (found: {
    token: string;
    id: string;
    code: string;
    design: LoadableDesign;
    originals: { fullResId: string; sha256: string }[];
  }) => {
    storeApi.getState().loadDesign(found.design);
    writeDesignLink(persistKey, { id: found.id, token: found.token, code: found.code });
    setPendingOpen(null);
    setRestoredDismissed(true);
    setOpenedCode(found.code);
    // The uploaded photos' print ORIGINALS, back into this device's IndexedDB under
    // the design's own ids — so print reads them exactly as on the first device.
    // The design is on screen already (it draws from previews); this only decides
    // print quality, so it runs behind it.
    void (async () => {
      for (const o of found.originals) {
        try {
          const res = await fetch("/api/school/designs/original", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ token: found.token, sha256: o.sha256 }),
          });
          if (res.ok) await putFullRes(o.fullResId, await res.blob());
        } catch {
          // Not restored: that photo prints from its preview, as before this existed.
        }
      }
    })();
  };
  useEffect(() => {
    const token = tokenFromHash(window.location.hash);
    if (!token || linkOpenRef.current) return;
    linkOpenRef.current = true;
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
    void (async () => {
      try {
        const res = await fetch("/api/school/designs/open", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          id?: string;
          code?: string;
          school?: string | null;
          design?: LoadableDesign;
          originals?: { fullResId: string; sha256: string }[];
          error?: string;
        };
        if (!res.ok || !data.ok || !data.id || !data.code || !data.design) {
          setSubmitState({ kind: "error", msg: data.error || "We couldn't open that saved design." });
          return;
        }
        // A design belongs to its school's builder. A link opened on another
        // school's page goes to its own, fragment and all.
        if (data.school && kit && data.school !== kit.slug) {
          window.location.replace(`/s/${data.school}#d=${token}`);
          return;
        }
        const found = { token, id: data.id, code: data.code, design: data.design, originals: data.originals ?? [] };
        if (savedAtLoad()) setPendingOpen(found);
        else openSaved(found);
      } catch {
        setSubmitState({ kind: "error", msg: "We couldn't open that saved design. Check your connection and try the link again." });
      }
    })();
    // Mount only: a link is read once, on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [exporting, setExporting] = useState(false);
  // Export result surfaced in a banner so the button is NEVER a silent no-op — and so
  // it carries a REAL tappable download link, which iOS Safari honors (a synthetic
  // <a download>.click() does not, which is why "won't allow me to export anything").
  const [exportResult, setExportResult] = useState<
    { kind: "rendering" | "ready" | "error"; msg: string; href?: string; filename?: string } | null
  >(null);
  const exportUrlRef = useRef<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [buying, setBuying] = useState(false);
  // A submit held at the rights gate. The gate normally fires at UPLOAD time, so
  // this is the second door: a design that already carried uploaded art before the
  // gate existed, or one whose accepted wording is no longer current, must not
  // reach production unattested just because it predates the rule.
  const [rightsFor, setRightsFor] = useState<null | "submit" | "buy">(null);
  const acceptArtworkRights = useDesignStore((s) => s.acceptArtworkRights);

  /**
   * True when this design may be sent. False means the gate is now open and the
   * caller should return — accepting it re-runs the action it interrupted.
   *
   * Reads the store FRESH rather than subscribing: `acceptArtworkRights` is a
   * synchronous zustand set, so the re-run below sees the acceptance immediately,
   * and a subscription here would re-render the whole builder for a value only
   * ever read on a click.
   */
  const artworkRightsSettled = (what: "submit" | "buy"): boolean => {
    const s = storeApi.getState();
    if (!designHasUploadedArt(s) || isCurrentAttestation(s.artworkRights)) return true;
    setRightsFor(what);
    return false;
  };
  // null = idle; otherwise the outcome of the last "Send to production" attempt.
  const [submitState, setSubmitState] = useState<
    { kind: "ok" | "not-configured" | "error"; msg: string } | null
  >(null);

  // Export the print files as a downloaded ZIP: the 4 separately-printable panel PNGs
  // (left/right/top/bottom) plus the assembled sheet as an OVERVIEW (do-not-print), so
  // the operator has exactly what the production email would carry. Client-side only —
  // no order, no payment. Falls back to a single assembled PNG if a design somehow has
  // no printable panels.
  const handleExportPrint = async () => {
    if (exporting) return;
    setExporting(true);
    setExportResult({ kind: "rendering", msg: "Rendering your print files..." });
    // Release any prior export URL before minting a new one.
    if (exportUrlRef.current) {
      URL.revokeObjectURL(exportUrlRef.current);
      exportUrlRef.current = null;
    }
    try {
      const s = storeApi.getState();
      // Every brand colour the screen paints with — see `schoolDesignOf`.
      const design = schoolDesignOf(s);
      const [overview, panelPngs] = await Promise.all([
        composeSchoolFrame(design),
        composeSchoolPanels(design),
      ]);
      const base = (s.designName || "school-frame").replace(/[^a-z0-9]+/gi, "-").replace(/^-+|-+$/g, "").toLowerCase() || "school-frame";

      let blob: Blob;
      let filename: string;
      if (panelPngs.length === 0) {
        // Nothing printable yet (empty design) → fall back to the assembled sheet.
        if (!overview) {
          setExportResult({ kind: "error", msg: "Nothing to export yet - add some tiles or art to the frame first." });
          return;
        }
        blob = new Blob([dataUrlToBytes(overview) as unknown as BlobPart], { type: "image/png" });
        filename = `${base}-print.png`;
      } else {
        const entries: ZipEntry[] = panelPngs.map((p) => ({
          name: `${base}-${p.id}.png`,
          data: dataUrlToBytes(p.dataUrl),
        }));
        if (overview) entries.push({ name: `${base}-OVERVIEW-do-not-print.png`, data: dataUrlToBytes(overview) });
        blob = makeZip(entries);
        filename = `${base}-print-panels.zip`;
      }

      const url = URL.createObjectURL(blob);
      exportUrlRef.current = url;

      // Desktop convenience: auto-trigger the download. iOS Safari ignores a synthetic
      // click, so the banner below ALSO shows a REAL anchor the user can tap to save.
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();

      setExportResult({
        kind: "ready",
        msg: filename.endsWith(".zip")
          ? "Your 4 panel print files are ready (zipped)."
          : "Your print file is ready.",
        href: url,
        filename,
      });
    } catch {
      setExportResult({ kind: "error", msg: "Couldn't render the print files. Please try again." });
    } finally {
      setExporting(false);
    }
  };

  // Send the finished design to production BY EMAIL — the whole order path (no
  // payment). Renders the same full-res print PNG as the export button, builds the
  // panel-grouped parts list, and POSTs both to /api/school/submit. The server owns
  // the recipient; this only reports back which of the three outcomes happened
  // (sent / email-not-configured-yet / error) so the button never lies.
  //
  // NOTHING SENDS FROM ONE TAP. Every Send (the header's and the graduate card's)
  // opens the send sheet, which renders the frame, asks who to reply to, and has
  // the one button that posts. The render starts the moment the sheet opens, so
  // the preview the parent approves IS the file that is sent — the design cannot
  // change behind a modal sheet.
  const [sendSheet, setSendSheet] = useState<
    | null
    | {
        rendered: { previewPng: string; printPng: string; panels: { name: string; dataUrl: string }[] } | null;
        failed: boolean;
        error: string | null;
        /** Saved even though delivery failed — shown with the error, so the parent
         *  keeps their code and link; "Try again" resends the same revision. */
        saved: { code: string; url: string | null } | null;
      }
  >(null);
  const sendRun = useRef(0);

  const openSend = async () => {
    if (!artworkRightsSettled("submit")) return;
    if (submitting || exporting || sendSheet) return;
    setSubmitState(null);
    const run = ++sendRun.current;
    setSendSheet({ rendered: null, failed: false, error: null, saved: null });
    try {
      // Every brand colour the screen paints with — see `schoolDesignOf`.
      const design = schoolDesignOf(storeApi.getState());
      // The assembled sheet is the OVERVIEW; the 4 panel PNGs are the print files
      // (each positioned separately on the bed — the seams are hard to hit assembled).
      const [printPng, panelPngs, previewPng] = await Promise.all([
        composeSchoolFrame(design),
        composeSchoolPanels(design),
        composeSchoolFrame(design, { orientation: "preview" }),
      ]);
      if (run !== sendRun.current) return; // closed (and maybe reopened) meanwhile
      setSendSheet((cur) =>
        cur && printPng && previewPng
          ? { ...cur, rendered: { previewPng, printPng, panels: panelPngs.map((p) => ({ name: p.id, dataUrl: p.dataUrl })) } }
          : cur && { ...cur, failed: true },
      );
    } catch {
      if (run === sendRun.current) setSendSheet((cur) => cur && { ...cur, failed: true });
    }
  };

  const closeSend = () => {
    sendRun.current++;
    setSendSheet(null);
  };

  /**
   * THE body Send and Buy both post (lib/school-designs/submission checks it the
   * same way for both): the rendered files, the parts list, the school, the
   * artwork's provenance, and THE SAVED DESIGN — the editable design itself, its
   * uploaded photos' originals, which saved design this browser's design already
   * is (so this is its next revision), and the frame it was drawn on.
   */
  const submissionBody = async (rendered: { printPng: string; panels: { name: string; dataUrl: string }[] }) => {
    const s = storeApi.getState();
    const design = loadableDesignOf(s);
    return {
      printPng: rendered.printPng,
      panels: rendered.panels,
      designName: s.designName,
      partsList: buildPanelPartsList({
        slots: s.slots,
        textBars: s.textBars,
        qrCode: s.qrCode,
        plateState: s.plateState,
        designName: s.designName,
        tileSizeInches: s.frameConfig.tileSizeInches,
        dieCut: s.dieCut,
        frameConfig: s.frameConfig,
        sections: s.sections,
      }),
      school: kit?.slug,
      artUploaded: designHasUploadedArt(s),
      artworkRights: s.artworkRights,
      design,
      originals: await originalsOf(design),
      link: readDesignLink(persistKey),
      variant,
      // THE PERSON celebrated, from the answers the parent already gave (no form):
      // the server keeps only these facts (lib/school-designs/people).
      student: s.intake
        ? {
            displayName: s.intake.name ?? null,
            gradYear: s.intake.year ?? null,
            activity: s.intake.activity ?? null,
            number: s.intake.number ?? null,
            relation: s.intake.buyerId ?? null,
          }
        : null,
      studentRef: readStudentRef(persistKey),
      // The funnel: this browser's anonymous id and the QR placement it came by.
      track: trackFor(kit?.slug),
    };
  };

  const handleSubmit = async (contact: OrderContact, opts: { emailLink: boolean; futureProducts: boolean }) => {
    const rendered = sendSheet?.rendered;
    if (!rendered || submitting) return;
    setSubmitting(true);
    setSendSheet((cur) => cur && { ...cur, error: null });
    try {
      const res = await fetch("/api/school/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // Who to reply to (required, checked again by the route) and whether to
        // email the parent their link, on top of the shared body.
        body: JSON.stringify({
          ...(await submissionBody(rendered)),
          // The future-products consent rides with the contact; the server dates it.
          contact: { ...contact, futureProducts: opts.futureProducts },
          emailLink: opts.emailLink,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        reason?: string;
        error?: string;
        saved?: SavedOut | null;
        linkEmailed?: boolean;
      };
      // Adopt what was saved whatever else happened, so a retry after a failed
      // email is this design's next revision rather than a second design.
      if (data.saved) writeDesignLink(persistKey, { id: data.saved.id, token: data.saved.token, code: data.saved.code });
      if (data.saved?.studentRef) writeStudentRef(persistKey, data.saved.studentRef);
      const info = (teamSent: boolean): SavedDesignInfo | null =>
        data.saved
          ? {
              code: data.saved.code,
              revision: data.saved.revision,
              url: data.saved.url,
              emailedTo: data.linkEmailed ? contact.email : null,
              teamSent,
            }
          : null;
      // The new outcome replaces the "opened your saved design" note.
      if (data.saved) setOpenedCode(null);
      if (res.ok && data.ok) {
        closeSend();
        const saved = info(true);
        if (saved) setSavedInfo(saved);
        else setSubmitState({ kind: "ok", msg: `Your design is on its way to our team. We'll reply to ${contact.email}.` });
      } else if (data.reason === "email-not-configured") {
        closeSend();
        const saved = info(false);
        if (saved) setSavedInfo(saved);
        else setSubmitState({
          kind: "not-configured",
          msg: "Sending is not switched on yet, so nothing was sent.",
        });
      } else {
        // Stays in the sheet, with what they typed, so a retry is one tap — and
        // with what WAS saved, so a failed delivery never hides the parent's link.
        const saved = data.saved ? { code: data.saved.code, url: data.saved.url } : null;
        setSendSheet(
          (cur) => cur && { ...cur, saved, error: data.error || "Couldn't send your design right now. Please try again." },
        );
      }
    } catch {
      setSendSheet((cur) => cur && { ...cur, error: "Something went wrong sending your design. Please try again." });
    } finally {
      setSubmitting(false);
    }
  };

  // Buy this frame — the DIRECT-TO-PARENT path. Same render pipeline as
  // handleSubmit, but instead of emailing the files it stashes them as a server
  // draft and hands the parent to Stripe; the paid session's webhook (and the
  // /thanks relay) fulfills from that draft. The school slug rides the checkout
  // metadata, which is the fundraiser's donation-attribution trail.
  // Seed the design from the intake. Badge lands in the two top corners the
  // block-tiling layouts use; name goes jersey-style on the bottom banner with
  // the class year as its tagline. All ordinary store writes — undoable,
  // editable, persisted like anything hand-placed.
  /**
   * Put the PERSON on the bottom banner and move the SCHOOL up to the top —
   * `writePersonOnBanner` (lib/utils/school-banner.ts), shared with the pilot
   * sample sheets so a sample can never say what a parent's frame would not.
   *
   * It writes through setSectionText, not setSectionMode: setSectionMode is the
   * EDITOR's switch — it selects the banner, so every chip tap and every
   * keystroke in the express opened the section editor under the frame
   * (shrinking it on a phone) and drew the gold selection ring round a banner
   * nobody tapped.
   */
  const writePerson = (
    api: ReturnType<typeof storeApi.getState>,
    person: { name?: string; tagline?: string },
  ) => writePersonOnBanner(api, kit, person);


  // The school's mascot and crest as badge ids — see `kitMarkIds`.
  const schoolMarks = useMemo(() => kitMarkIds(kit), [kit]);

  /**
   * APPLY A FINISHED DESIGN. The one-tap path, and the one most people will use.
   *
   * Clears first: a preset is a whole frame, not a sprinkle, and leaving the
   * previous badges underneath produces a hybrid nobody chose. The intake's
   * activity fills a preset's ACTIVITY positions — on the shipping (flush) frame
   * only "What they do" has any. "Graduate" and "Just the school" lay the school's
   * marks, and on a school with ONE mark the second position is a signature
   * stand-in that the chosen activity replaces (`presetTiles`), so the frame never
   * shows a sport other than the one in the menu.
   */
  const activityRef = useRef<HTMLSelectElement>(null);

  /** Clear the frame and lay a preset's badges on it — the shared `layPreset`
   *  every one-tap path uses, with this school's marks. */
  const layPreset = (preset: SchoolPreset, activity: string | null) =>
    layPresetOn(storeApi.getState(), preset, activity, schoolMarks);

  const applyFramePreset = (preset: SchoolPreset, activity: string = kidActivity) => {
    // A design that is ABOUT the sport must not guess one. Applying it with
    // nothing chosen used to drop a stock trophy in, which is the generic result
    // the preset exists to avoid. It waits for the activity menu instead.
    if (preset.needsActivity && !activity) {
      setAwaitingActivity(true);
      activityRef.current?.focus();
      activityRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
      return;
    }
    setAwaitingActivity(false);
    layPreset(preset, activity || null);
    const api = storeApi.getState();
    // The BUYER owns this line, not the preset: a grandparent applying
    // "Graduate" wants their relationship on it, which is the whole reason
    // they are buying a second frame for a student who already has one.
    writePerson(api, { name: kidName, tagline: taglineNow() });
    setActivePreset(preset.id);
  };


  /**
   * ONE TAP on a banner line puts it on the frame — PROUD PARENT, SENIOR, #12 —
   * with no second "See it on the frame" step. Also used as the year, number and
   * own-words fields change, so the banner follows them the way it follows the
   * express card. A line with nothing to say yet (the number chip before a number
   * is typed, with no year) leaves the banner as it is.
   */
  const writeLine = (over: Parameters<typeof taglineNow>[0]) => {
    // A field emptied back to nothing (own words cleared, "Year…" chosen again)
    // takes its words OFF the banner — the buyer's default line goes back, the
    // same rule the name field and the buyer chips follow.
    const tagline = taglineNow(over) || defaultTagline(buyer, over?.year ?? kidYear);
    writePerson(storeApi.getState(), { tagline });
  };

  const changeLineText = (text: string) => {
    setLineText(text);
    writeLine({ text });
  };
  const changeName = (value: string) => {
    setKidName(value);
    // LIVE, like every other control here. Blank puts the mascot back on the
    // banner rather than leaving the last letter.
    const api = storeApi.getState();
    const name = value.trim();
    if (name) writePerson(api, { name, tagline: taglineNow() });
    else if (kit) api.setSectionText("bottom", { text: kit.banners.bottom });
  };
  /**
   * A PASTE into a banner field lands whole words only. `maxLength` alone slices
   * whatever is pasted at the limit, mid-word; this fits the pasted text into the
   * room left at a word boundary, with emoji and line breaks already gone.
   */
  const pasteFitted =
    (max: number, commit: (value: string) => void) => (e: React.ClipboardEvent<HTMLInputElement>) => {
      const el = e.currentTarget;
      const start = el.selectionStart ?? el.value.length;
      const end = el.selectionEnd ?? el.value.length;
      const before = el.value.slice(0, start);
      const after = el.value.slice(end);
      const pasted = bannerTypeable(e.clipboardData.getData("text"));
      e.preventDefault();
      commit(before + fitAtWord(pasted, max - before.length - after.length) + after);
    };

  // BUY — save the design as a revision, show its PROOF, record the parent's
  // approval on that exact revision, then pay for it. Checkout starts only on an
  // approved revision, and production sends only an approved, untouched one
  // (lib/order/fulfill-school), so "nothing prints until you've said yes" is
  // enforced end to end rather than promised.
  const [proof, setProof] = useState<
    null | { saved: SavedOut; image: string; lettering: string[]; error: string | null }
  >(null);

  const handleBuy = async () => {
    if (!artworkRightsSettled("buy")) return;
    if (buying || submitting || exporting) return;
    setBuying(true);
    setSubmitState(null);
    try {
      // Every brand colour the screen paints with — see `schoolDesignOf`.
      const design = schoolDesignOf(storeApi.getState());
      const [printPng, panelPngs, previewPng] = await Promise.all([composeSchoolFrame(design), composeSchoolPanels(design), composeSchoolFrame(design, { orientation: "preview" })]);
      if (!printPng || !previewPng) {
        setSubmitState({ kind: "error", msg: "Couldn't render your frame's print file. Try again." });
        return;
      }
      const body = await submissionBody({ printPng, panels: panelPngs.map((p) => ({ name: p.id, dataUrl: p.dataUrl })) });
      const res = await fetch("/api/school/designs/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; saved?: SavedOut; error?: string };
      if (!res.ok || !data.saved) {
        setSubmitState({ kind: "error", msg: data.error || "Couldn't save your design for checkout. Please try again." });
        return;
      }
      writeDesignLink(persistKey, { id: data.saved.id, token: data.saved.token, code: data.saved.code });
      if (data.saved.studentRef) writeStudentRef(persistKey, data.saved.studentRef);
      // Every line of lettering, in reading order, for the parent to check.
      const lettering = designLettering(storeApi.getState());
      setProof({ saved: data.saved, image: previewPng, lettering, error: null });
    } catch {
      setSubmitState({ kind: "error", msg: "Something went wrong starting checkout. Please try again." });
    } finally {
      setBuying(false);
    }
  };

  const approveAndPay = async (giftCents: number) => {
    if (!proof || buying) return;
    setBuying(true);
    setProof((cur) => cur && { ...cur, error: null });
    const fail = (msg: string) => setProof((cur) => cur && { ...cur, error: msg });
    try {
      const { token, revision } = proof.saved;
      const approved = await fetch("/api/school/designs/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, revision }),
      });
      if (!approved.ok) return fail("We couldn't record your approval. Please try again.");
      const res = await fetch("/api/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "school-frame", token, revision, giftCents, track: trackFor(kit?.slug) }),
      });
      const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
      if (res.ok && data.url) {
        window.location.assign(data.url);
        return; // navigating away — leave the button in its busy state
      }
      fail(data.error || "Couldn't start checkout. Please try again.");
    } catch {
      fail("Something went wrong starting checkout. Please try again.");
    } finally {
      setBuying(false);
    }
  };

  // Uploaded mascot images can push this browser's storage over its limit. If a
  // save is rejected we warn instead of losing the design silently on reload.
  useEffect(() => onPersistQuotaExceeded(() => setStorageFull(true)), []);

  // Was this load a RESTORE? Read the blob rather than inferring from state: a
  // seeded first visit and a restored design look identical in the store, and the
  // difference is exactly what the notice is about.
  //
  // useSyncExternalStore rather than an effect because the answer is fixed for the
  // life of the page — there is nothing to subscribe to — and it gives a correct
  // SSR value (false) instead of rendering the banner then taking it away. Fixed
  // means MEMOISED (`savedAtLoad`): the store writes its blob on the first edit of
  // a first visit, and a live read would then announce a restore that never was.
  const wasRestored = useSyncExternalStore(() => () => {}, savedAtLoad, () => false);
  // One question at a time: while a saved design's link asks "Open it?", the
  // restore notice (a second question about the same slot) waits.
  const restoredNotice = wasRestored && !restoredDismissed && !pendingOpen;

  // NOTE — there is deliberately no "seed the school frame" effect here.
  //
  // There used to be one: an unconditional `loadDesign({ frameConfig: SCHOOL_FRAME_CONFIG,
  // slots: {}, textBars: [] })` on mount. `loadDesign` is a FULL replace, and persist
  // hydrates synchronously from localStorage during store construction — so the effect
  // ran one frame after hydration and wiped the returning user's entire design (and,
  // because persist subscribes to changes, wrote the blank back over their saved blob).
  // It also made `migrateSchoolDesign` unobservable: its output was overwritten before
  // anything could read it.
  //
  // The frame is now owned by the store instance (see `createDesignStore`'s
  // `frameConfig` option, applied to initial state, hydrate-merge and loadDesign), which
  // is where a single-SKU product's fixed geometry belongs. Hydration is authoritative;
  // no effect can clobber it.

  return (
    <div
      className="workbench-bg min-h-screen flex flex-col"
      style={{ "--ff-header-h": `${headerH}px`, "--ff-dock-h": `${dockH}px` } as React.CSSProperties}
    >
      {/* Header — school context + the plate state picker (the real StateSelector,
          wired to the shared store). No storefront/order flow.

          It used to be a solid-ink bar, which made it the highest-contrast object on
          the page at 15.11:1 — louder than the product it exists to frame. A white
          bar with a hairline puts that contrast budget back where it belongs.

          The "Internal prototype · fork of the live builder" strapline is gone
          rather than restyled: it is dev scaffolding, and this page is shown to
          parents deciding whether to spend money. */}
      <header
        ref={headerRef}
        className="ff-app-header sticky top-0 z-40 flex flex-nowrap items-center justify-between gap-2 border-b border-[var(--ff-line)] bg-[var(--ff-card)] px-3 py-1.5 sm:gap-3 sm:px-4 sm:py-2.5"
        // A notch or a landscape phone's sensor housing never sits on the controls.
        style={{
          paddingTop: "max(6px, env(safe-area-inset-top))",
          paddingLeft: "max(12px, env(safe-area-inset-left))",
          paddingRight: "max(12px, env(safe-area-inset-right))",
        }}
      >
        <h1 className="ff-h1 flex min-w-0 items-center gap-1.5">
          {/* The owner's logo, REVERSED (paper + brass) for the dark glass header —
              the same file as the /school hero. The alt text is the heading. */}
          <Image
            src="/brand/msf-logo-reverse.png"
            alt="MySchoolFrame"
            width={800}
            height={410}
            priority
            // 30px tall on a phone (crisp at 3x), 40px from sm up, where a 1x
            // screen drew "FRAME" about 6px tall from a 64px source.
            sizes="(min-width: 640px) 160px, 64px"
            className="h-[30px] w-auto shrink-0 sm:h-10"
          />
          {kit && <span className="ff-h1-school min-w-0 truncate"> · {kit.shortName} {kit.mascot}</span>}
        </h1>
        <div className="flex shrink-0 flex-nowrap items-center justify-end gap-1.5 sm:gap-2">
          <span className="ff-label hidden sm:block">Plate</span>
          {/* On a phone the plate picker lives under "Colors and plate": the bar
              keeps its width for the school's name and Send. */}
          <div className="hidden sm:block">
            <StateSelector theme="header" />
          </div>
          {/* Two actions, ONE of them primary. Exporting a file is the power-user
              path; sending the design to be made is the thing this page is for. */}
          {/* Production tool, not a customer action: on the lab routes only (see
              `operatorTools`). The result banner still carries the real download
              link (iOS needs a tappable <a>), so the flow past this button is
              unchanged. Labelled, and never dimmed as if it were disabled. */}
          {operatorTools && <button
            type="button"
            onClick={handleExportPrint}
            disabled={exporting}
            title="Export print files (production)"
            aria-label="Export print files"
            className="ff-btn ff-btn-secondary ff-btn-sm shrink-0 whitespace-nowrap max-lg:min-h-11"
          >
            {exporting ? (
              <span className="animate-spin inline-block" aria-hidden>⚙</span>
            ) : (
              <>
                <span aria-hidden>⚙</span>
                <span className="hidden sm:inline"> Print files</span>
              </>
            )}
          </button>}
          {/* Send is the PRIMARY action while checkout is parked, and steps back to
              secondary the moment Buy exists. Derived from the one switch, so
              opening checkout is never a second edit someone forgets to make. */}
          {!productionSendPaused && checkout !== "staff" && <button
            type="button"
            onClick={() => void openSend()}
            disabled={submitting || exporting || buying}
            title="Send your finished design to our team without ordering"
            aria-haspopup="dialog"
            className={`ff-btn ${buyOpen ? "ff-btn-secondary" : "ff-btn-primary"} ff-btn-sm shrink-0 whitespace-nowrap max-lg:min-h-11`}
          >
            {submitting ? (
              "Sending..."
            ) : (
              // ONE child: .ff-btn is a flex container with a gap, and three
              // loose text/span items got that gap between every word.
              <span>
                Send<span className="hidden sm:inline"> my</span> design
              </span>
            )}
          </button>}
          {/* Direct checkout is PARKED until the owner confirms the placeholder
              pricing. The switch and the reasoning live together in
              config/offers.ts (SCHOOL_CHECKOUT_OPEN) rather than as a bare `false`
              here, so the reason travels with the code that obeys it. */}
          {buyOpen && (
            <button
              type="button"
              onClick={handleBuy}
              disabled={buying || submitting || exporting}
              title={checkout === "staff" ? "Staff test: checkout is still closed to parents" : "Order this frame, secure checkout"}
              className="ff-btn ff-btn-primary ff-btn-sm shrink-0 whitespace-nowrap max-lg:min-h-11"
            >
              {buying ? "Starting checkout..." : checkout === "staff" ? (
                <span>Live pilot test ($0, no print)</span>
              ) : (
                <span>Buy<span className="hidden sm:inline"> this frame</span></span>
              )}
            </button>
          )}
        </div>
      </header>

      {/* The three status banners. Each was a saturated fill (cyan / gold / red)
          with white or near-black text; two of the three failed AA outright. They
          are now tinted surfaces with a matching dark ink — ok 7.01:1, warn 7.30:1,
          error 6.41:1 — which also stops a transient banner out-shouting the frame. */}
      {submitState && (
        <div
          role="status"
          className={`ff-banner flex items-start justify-between gap-3 px-4 py-2.5 ${
            submitState.kind === "ok"
              ? "ff-banner-ok"
              : submitState.kind === "not-configured"
                ? "ff-banner-warn"
                : "ff-banner-error"
          }`}
        >
          <p className="text-[13px] leading-snug">{submitState.msg}</p>
          <button type="button" onClick={() => setSubmitState(null)} className="ff-chip shrink-0 max-lg:min-h-11">
            Dismiss
          </button>
        </div>
      )}

      {savedInfo && <SavedDesignBanner info={savedInfo} onDismiss={() => setSavedInfo(null)} />}

      {pendingOpen && (
        <OpenSavedDesignPrompt
          code={pendingOpen.code}
          onOpen={() => openSaved(pendingOpen)}
          onKeep={() => {
            setPendingOpen(null);
            // "Keep mine" already answered the restore notice's question too.
            setRestoredDismissed(true);
          }}
        />
      )}

      {openedCode && (
        <div role="status" className="ff-banner ff-banner-info flex items-start justify-between gap-3 px-4 py-2.5">
          <p className="text-[13px] leading-snug">
            Opened your saved design <strong className="whitespace-nowrap">{openedCode}</strong>. Changes stay on this device until you send it again.
          </p>
          <button type="button" onClick={() => setOpenedCode(null)} className="ff-chip shrink-0 max-lg:min-h-11">
            Dismiss
          </button>
        </div>
      )}

      {exportResult && (
        <div
          role="status"
          className={`ff-banner flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 ${
            exportResult.kind === "ready"
              ? "ff-banner-ok"
              : exportResult.kind === "rendering"
                ? "ff-banner-warn"
                : "ff-banner-error"
          }`}
        >
          <p className="text-[13px] leading-snug">
            {exportResult.msg}
            {exportResult.kind === "ready" && (
              // The old copy ended in an arrow pointing at a button whose position on
              // the line is not guaranteed — it wraps on a narrow window. Name the
              // button instead.
              <span> If the download did not start, use the Download button.</span>
            )}
          </p>
          <div className="flex shrink-0 items-center gap-2">
            {exportResult.kind === "ready" && exportResult.href && (
              // A REAL anchor the user taps — this is what downloads on iOS Safari.
              <a
                href={exportResult.href}
                download={exportResult.filename}
                className="ff-btn ff-btn-secondary ff-btn-sm no-underline"
              >
                <DownloadIcon />
                Download{exportResult.filename?.endsWith(".zip") ? " .zip" : ""}
              </a>
            )}
            {exportResult.kind !== "rendering" && (
              <button
                type="button"
                onClick={() => setExportResult(null)}
                className="ff-chip shrink-0"
              >
                Dismiss
              </button>
            )}
          </div>
        </div>
      )}

      {storageFull && (
        <div className="ff-banner ff-banner-error flex items-start justify-between gap-3 px-4 py-2.5">
          <p className="text-[13px] leading-snug">
            This browser&apos;s storage is full, so your latest change may not be saved
            for next time. A smaller image may help, or you&apos;re welcome to{" "}
            {buyOpen ? "order this design now" : "send us this design now"} so
            nothing gets lost.
          </p>
          <button type="button" onClick={() => setStorageFull(false)} className="ff-chip shrink-0">
            Dismiss
          </button>
        </div>
      )}

      {/* Reload RESTORES your design rather than clearing it — which is what you want
          when a tab closes by accident, and not what you want when you are starting a
          new school. Both readings are legitimate, so say which one happened and make
          the other one available, instead of picking for the user.

          Offered, never imposed: a modal on every load would tax the common case
          (coming back to finish) to serve the rarer one. */}
      {/* Informational, not a warning — so it gets the neutral banner rather than the
          gold one it used to share with "email isn't configured". A restore is the
          expected outcome of a reload, and colouring it like a problem said
          otherwise. */}
      {restoredNotice && (
        <div className="ff-banner ff-banner-info flex flex-wrap items-center justify-between gap-3 px-4 py-2">
          <p className="text-[13px] leading-snug">We restored your last design.</p>
          {/* Phone-sized targets, well apart: "Start fresh" throws the design away
              and sat 26px tall right beside "Keep it". */}
          <div className="flex shrink-0 items-center gap-3">
            <button
              type="button"
              onClick={() => {
                // "Start fresh" = the frame as this page arrives, i.e. the kit's
                // dressed demo. The Clear button in QuickActions means the other
                // thing and passes nothing.
                clearAll({ reseed: true });
                // A fresh start is a new design: the next Send must not file it
                // as the next revision of the one just thrown away.
                writeDesignLink(persistKey, null);
                setRestoredDismissed(true);
              }}
              className="ff-btn ff-btn-danger ff-btn-sm max-lg:min-h-11"
            >
              Start fresh
            </button>
            <button
              type="button"
              onClick={() => setRestoredDismissed(true)}
              className="ff-btn ff-btn-secondary ff-btn-sm max-lg:min-h-11"
            >
              Keep it
            </button>
          </div>
        </div>
      )}

      {/* The school's welcome, BELOW the app chrome and above the builder.
          It is passed in rather than rendered by the page around this component
          so that the chrome — wordmark, plate picker, Send, and the restore
          banner — sits at the very top of the page instead of landing between
          the hero and the frame, where it broke the read straight through from
          "this is your school" to "here is your frame". */}
      {hero}

      <DndProvider
        onOverSlotChange={setOverSlotId}
        onBannerPreviewChange={setBannerPreview}
        onSnappetPreviewChange={setSnappetPreview}
      >
        {/* Layout MIRRORS /build: a LEFT tools rail (photo upload, frame width, the
            section pickers, and the tile palette — the palette scrolls inside its own
            42vh box, so the rail never grows tall) and a RIGHT column with the frame
            preview on top of the ONE active editor beneath it. Because the tools live
            in the bounded left rail, the frame + its editor fit the viewport without a
            long stack pushing the frame out of view. On MOBILE it collapses to one
            column: tools rail (1) -> frame + editor (2). */}
        {/* `pt-0` deliberately: the frame is the subject of this page and should meet
            the chrome above it, not float below a band of dead space. */}
        {/* A FLEX column on a phone, the two-column grid on a desktop. The
            difference matters for one reason: a sticky element can only stick
            within its containing block, and a one-column grid gives every item a
            row of its own — the pinned frame would have unstuck the moment its
            own row scrolled past. In a flex column the containing block is all of
            <main>, so the frame stays pinned while every tool below it scrolls. */}
        <main className="flex-1 flex flex-col lg:grid lg:grid-cols-[340px_minmax(0,1fr)] gap-4 px-4 pb-6 pt-0 mx-auto w-full max-w-[1560px] lg:items-start">
          {/* LEFT tools rail on a desktop; on a phone its blocks follow the intake,
              in the order a parent uses them (see the `max-lg:order-*` on each):
              badges, then a photo, then colours, then Send.

              Desktop keeps its own order — upload, palette, colours — because there
              the palette is a tall scrolling grid and the photo would sink under it.
              On a phone the tray is one short row, and badges come first because
              "tap a badge, then tap the frame" is the thing everyone does.

              The side-panel width toggle is gone from the UI. The builder is locked to
              2 tiles per side panel — the roomy-margin option — so the control only
              ever offered a worse answer. `PanelWidthToggle` and the underlying
              `setWingColumns` are intact for when a second size is a real product. */}
          <div className="order-3 lg:order-none min-w-0 flex flex-col gap-4">
            {/* Brand scan is the GENERIC builder's school picker. An AUTHORED kit
                page already IS the school — showing "paste your school's website"
                there undercuts the whole personalized pitch.
                A THIN kit is the third case and the reason `brandScan` exists: the
                page knows which school it is and does NOT know its colours, so the
                ask is neither generic nor redundant, and what it finds is kept for
                every parent from that school after this one.

                It PLACES NOTHING itself: an "Add to frame" tap builds a File from the
                candidate's full-res PNG and hands it to the same `useSnappetUpload.begin`
                that UploadPhotoButton calls, so the aspect-locked crop, the live DPI
                gate and the square rule all still apply. */}
            {brandScan ? (
              <SchoolBrandImport
                slug={brandScan.slug}
                heading={brandScan.heading}
                blurb={brandScan.blurb}
              />
            ) : (
              !kit && <SchoolBrandImport />
            )}
            {/* Their own photo: above the badge library on a desktop (the picture
                of their kid is the most personal thing on the frame, and it was
                buried under a long scrolling palette), after the one-row tray on
                a phone. */}
            <section className="flex flex-col gap-2 max-lg:order-2" aria-labelledby="msf-step-photo">
              <h2 id="msf-step-photo" className="msf-step-head msf-step-head--phone">
                Add a photo <span className="msf-step-aside">optional</span>
              </h2>
              <UploadPhotoButton />
            </section>
            {/* The school's own marks lead its palette — a SLUH parent finds the
                Billiken before the generic badges. Empty for the kitless builder. */}
            <section className="flex min-w-0 flex-col gap-2 max-lg:order-1" aria-labelledby="msf-step-badges">
              <h2 id="msf-step-badges" className="msf-step-head msf-step-head--phone">Add badges</h2>
              <TilePalette
                surfacedSetIds={SCHOOL_SURFACED_SET_IDS}
                extraPieces={kitMarks}
                // No pill on a phone: the pinned status line under the frame already
                // says what to do, and a second, different instruction 100px below it
                // wrapped to a lumpy two-line capsule at 390. Fill / Random / Mirror
                // are rarely what a parent is after — they wait behind Tools.
                mobileHint={null}
                mobileToolsOpen={false}
                // One noun for one thing: the school builder calls them badges.
                desktopHint="Pick a badge, then click a spot on the frame, or drag it on. Drag a badge off to remove it."
              />
            </section>
            {/* Colours and the plate's state: one decision each, made once, so on a
                phone they wait behind a heading instead of filling a screen. Always
                open on a desktop, where the rail has the room. */}
            <section className="flex flex-col gap-2 max-lg:order-3" aria-labelledby="msf-step-colors">
              <h2 id="msf-step-colors" className="msf-step-head msf-step-head--phone">
                <button
                  type="button"
                  className="msf-step-toggle"
                  aria-expanded={colorsOpen}
                  aria-controls="msf-colors-body"
                  onClick={() => setColorsOpen((o) => !o)}
                >
                  <span>
                    Colors and plate <span className="msf-step-aside">optional</span>
                  </span>
                  <svg aria-hidden width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="msf-step-chevron">
                    <path d="M6 9l6 6 6-6" />
                  </svg>
                </button>
              </h2>
              <div id="msf-colors-body" className={`flex flex-col gap-3 ${colorsOpen ? "" : "max-lg:hidden"}`}>
                <FrameColorPicker />
                {/* The header carries the plate picker from a small tablet up; a
                    phone's header keeps its room for the school's name and Send. */}
                <div className="sm:hidden">
                <label className="ff-panel msf-field p-4">
                  <span className="ff-h2">License plate</span>
                  <span className="ff-help">The state on the plate in the picture.</span>
                  <select
                    name="plate-state"
                    value={plateState}
                    onChange={(e) => setPlateState(e.target.value)}
                    className="msf-input mt-1"
                  >
                    {plateDesigns.map((plate) => (
                      <option key={plate.abbr} value={plate.abbr}>
                        {plate.state}
                      </option>
                    ))}
                  </select>
                </label>
                </div>
              </div>
            </section>
            {/* SEND, at the end of the path on a phone — the header's Send is always
                there too, but this is where a parent who has worked down the page
                arrives, and it says what happens next before she taps. */}
            {!productionSendPaused && checkout !== "staff" && <section className="flex flex-col gap-2 max-lg:order-4 lg:hidden" aria-labelledby="msf-step-send">
              <h2 id="msf-step-send" className="msf-step-head msf-step-head--phone">Send it to us</h2>
              <div className="ff-panel flex flex-col gap-3 p-4">
                {kit?.welcome?.ordering && <p className="msf-send-copy">{kit.welcome.ordering}</p>}
                <button
                  type="button"
                  onClick={() => void openSend()}
                  disabled={submitting || exporting || buying}
                  aria-haspopup="dialog"
                  className="ff-btn ff-btn-primary ff-btn-block min-h-12 !text-base"
                >
                  {submitting ? "Sending..." : "Send my design"}
                </button>
                <p className="ff-help text-center">{NOTHING_PRINTS_UNTIL_YES}</p>
              </div>
            </section>}
            {/* The school's story, which the hero shows on a tablet. At the foot of
                the tools on a phone AND a desktop, where it no longer keeps the
                frame off the first screen (at 1440 x 900 the full band put the
                frame's top edge below the fold). The desktop also gets the ordering
                sentence here; a phone has it in "Send it to us" above. */}
            {kit?.welcome && kit.welcome.message.length > 0 && (
              <div className="msf-about max-lg:order-5 sm:max-lg:hidden">
                {kit.welcome.message.map((m, i) => (
                  <p key={m.slice(0, 24)} className={i > 0 ? "hidden lg:block" : undefined}>{m}</p>
                ))}
                {kit.welcome.ordering && <p className="hidden lg:block">{kit.welcome.ordering}</p>}
              </div>
            )}
          </div>

          {/* RIGHT column — the frame, pinned, with the editor in its own pane below.

              THE FRAME FLOATS AGAIN, on desktop, and the three ways it failed before
              are all addressed by the SHAPE of this column rather than traded against
              each other:

              1. Sticking the FRAME alone let the editor — a static sibling — slide up
                 over it and swallow it whole. A float you scroll away from is not a
                 float. So the whole COLUMN pins instead, and the frame keeps its place
                 at the top of it.

              2. Sticking the column previously CLIPPED the editor, because the column
                 was capped to the viewport and the editor simply ran off the end. It
                 now scrolls inside its own pane (`overflow-y-auto` under `min-h-0`),
                 so a long panel is fully reachable and the frame never moves.

              3. A frame taller than the window cannot pin usefully. It is aspect-locked
                 and sized from its WIDTH, so the height cap is expressed as the
                 max-width below, derived from the live geometry rather than guessed.

              On a phone this column dissolves (`contents`) into <main>'s flex column,
              so only the frame's own dock pins (see it below). */}
          <div className="contents lg:flex lg:order-none lg:flex-col lg:gap-6 lg:min-w-0 lg:sticky lg:top-[calc(var(--ff-header-h,0px)+12px)] lg:h-[calc(100vh-var(--ff-header-h,0px)-1.5rem)]">
            {/* `contents` on a phone: its children become items of <main>'s flex
                column, so the pinned stage below is stuck against <main> and not
                against this box, which ends right under the frame. */}
            <div className="contents lg:flex lg:flex-col lg:gap-3 lg:order-none lg:w-full lg:min-w-0 lg:shrink-0">
              {/* THE INTAKE — one form, in the order a parent decides: a design,
                  then who it is for and what goes on the banner. Every control
                  writes the frame at once; there is nothing to apply.

                  On a phone it comes AFTER the frame (`max-lg:order-2`: past the
                  pinned dock and the section editor), so the first screen is the
                  school and its frame, and these fields scroll under the frame
                  they edit. On a desktop it sits above the stage in the pinned
                  column, as one panel. */}
              <div ref={intakeRef} data-intake className="msf-intake max-lg:order-2">
                <section className="msf-intake-step" aria-labelledby="msf-step-design">
                  {/* START FROM A DESIGN. Ordered for the buyer: a grandparent
                      shopping a graduation gift sees Graduate first, an alum sees
                      the crest. */}
                  <h2 id="msf-step-design" className="msf-step-head">Start with a design</h2>
                  <div className="ff-panel msf-intake-card">
                  <div className="msf-presets">
                    {presetsFor(buyerId, presets).map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => applyFramePreset(preset)}
                        aria-pressed={activePreset === preset.id}
                        title={presetBlurb(preset, kidActivity || null, schoolMarks, (id) => getPiece(id)?.name)}
                        className="msf-preset"
                      >
                        <span aria-hidden="true" className="msf-preset-icon">{preset.icon}</span>
                        <span className="msf-preset-name">{preset.name}</span>
                      </button>
                    ))}
                  </div>
                  {awaitingActivity && !kidActivity && (
                    <p role="status" className="msf-intake-note">
                      Pick what they do just below, and we&apos;ll build the frame around it.
                    </p>
                  )}
                  </div>
                </section>

                <section className="msf-intake-step" aria-labelledby="msf-step-theirs">
                  <h2 id="msf-step-theirs" className="msf-step-head">Make it theirs</h2>
                  <div className="ff-panel msf-intake-card">
                  {/* WHO IS BUYING. Five answers, and it rewords everything below
                      it. A senior buying for their own car, a grandparent, an alum
                      and a coach were all being asked for "their last name" and a
                      class year from the next four. */}
                  <div className="msf-field">
                    <span className="msf-label" id="msf-who">Who&apos;s it for?</span>
                    <div role="radiogroup" aria-labelledby="msf-who" className="msf-pills">
                      {BUYERS.map((b) => (
                        <button
                          key={b.id}
                          type="button"
                          role="radio"
                          aria-checked={b.id === buyerId}
                          onClick={() => chooseBuyer(b.id)}
                          className="msf-pill"
                        >
                          {b.chip}
                        </button>
                      ))}
                    </div>
                  </div>
                  {/* ACTIVITY AND YEAR FIRST, the name last and optional. The
                      owner's call: a frame leads with Class of 2027, #12, Senior,
                      Orchestra or Proud Parent, not the student's full name. */}
                  <div className="msf-row">
                    <label className="msf-field msf-grow">
                      <span className="msf-label">{buyer.activityLabel}</span>
                      <select
                        ref={activityRef}
                        name="kid-activity"
                        value={kidActivity}
                        onChange={(e) => {
                          const next = e.target.value;
                          setKidActivity(next);
                          // LIVE: picking an activity builds the "What they do" frame
                          // around it at once — no "See it on the frame" step, which the
                          // owner found clunky (2026-09-24). Laying a preset is ONE undo
                          // step, so a parent who had rearranged badges gets them back
                          // with a single Undo.
                          const athlete = getPreset("athlete", presets);
                          if (next && athlete) applyFramePreset(athlete, next);
                        }}
                        className="msf-input"
                      >
                        <option value="">Choose an activity…</option>
                        {/* Grouped rather than one flat run of forty. A native
                            select on a phone shows the group headers, which is the
                            difference between scanning and scrolling. */}
                        {ACTIVITY_GROUPS.map((group) => (
                          <optgroup key={group} label={group}>
                            {ACTIVITIES.filter((a) => a.group === group).map((a) => (
                              <option key={a.id} value={a.id}>
                                {a.label}
                              </option>
                            ))}
                          </optgroup>
                        ))}
                      </select>
                    </label>
                    {buyer.yearLabel && (
                      <label className="msf-field msf-year">
                        <span className="msf-label">{buyer.yearLabel}</span>
                        <select
                          name="kid-year"
                          value={kidYear}
                          onChange={(e) => {
                            setKidYear(e.target.value);
                            writeLine({ year: e.target.value });
                          }}
                          className="msf-input"
                        >
                          <option value="">Year…</option>
                          {/* The RANGE follows the buyer. Current students only for a
                              parent or a senior; sixty years back for an alum, who
                              previously could not enter their own class at all. */}
                          {yearsFor(buyer.yearRange).map((y) => (
                            <option key={y}>{y}</option>
                          ))}
                        </select>
                      </label>
                    )}
                  </div>
                  {/* THE BANNER LINE, one tap each. The list is the buyer's own
                      (data/frame-buyers.ts), so a grandparent is offered PROUD
                      GRANDPARENT first and staff only their own words. */}
                  <div className="msf-field">
                    <span className="msf-label" id="msf-line">Line on the banner</span>
                    <div role="radiogroup" aria-labelledby="msf-line" className="msf-pills">
                      {buyer.lines.map((id) => {
                        const option = BANNER_LINES[id];
                        // The achievement lines share ONE chip, drawn where the first
                        // of them sits; its menu (below) picks which.
                        if (option.achievement) {
                          if (id !== achievements[0]) return null;
                          const pick = onAchievement && line ? line : id;
                          return (
                            <button
                              key="achievement"
                              type="button"
                              role="radio"
                              aria-checked={onAchievement}
                              onClick={() => {
                                setLineChoice(pick);
                                writeLine({ line: pick });
                              }}
                              className="msf-pill"
                            >
                              {onAchievement ? BANNER_LINES[pick].chip : "Achievement"}
                            </button>
                          );
                        }
                        const label = id === "class" && kidYear ? `Class of ${kidYear}` : option.chip;
                        return (
                          <button
                            key={id}
                            type="button"
                            role="radio"
                            aria-checked={line === id}
                            onClick={() => {
                              setLineChoice(id);
                              writeLine({ line: id });
                            }}
                            className="msf-pill"
                          >
                            {label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div className="msf-row">
                    {/* THE NUMBER, for ANY activity. It used to appear only for the
                        jersey sports; a cellist has a chair and a runner a bib, and
                        "#12" is one of the lines the owner wants to lead with. */}
                    {line && BANNER_LINES[line].asks === "number" && (
                      <label className="msf-field msf-year">
                        <span className="msf-label">Number</span>
                        <input
                          type="text"
                          inputMode="numeric"
                          name="kid-number"
                          value={kidNumber}
                          onChange={(e) => {
                            const n = e.target.value.replace(/\D/g, "").slice(0, 2);
                            setKidNumber(n);
                            writeLine({ number: n });
                          }}
                          placeholder="12"
                          className="msf-input"
                        />
                      </label>
                    )}
                    {onAchievement && line && (
                      <label className="msf-field msf-grow">
                        <span className="msf-label">Achievement</span>
                        <select
                          name="kid-achievement"
                          value={line}
                          onChange={(e) => {
                            const id = e.target.value as BannerLineId;
                            setLineChoice(id);
                            writeLine({ line: id });
                          }}
                          className="msf-input"
                        >
                          {achievements.map((id) => (
                            <option key={id} value={id}>
                              {BANNER_LINES[id].chip}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    {line && BANNER_LINES[line].asks === "text" && (
                      <label className="msf-field msf-grow">
                        <span className="msf-label">Your line</span>
                        <input
                          type="text"
                          name="kid-line"
                          value={lineText}
                          onChange={(e) => changeLineText(bannerTypeable(e.target.value))}
                          onPaste={pasteFitted(24, changeLineText)}
                          placeholder="e.g. GO CATS"
                          maxLength={24}
                          className="msf-input msf-caps"
                        />
                      </label>
                    )}
                    <label className="msf-field msf-grow">
                      <span className="msf-label">{buyer.nameLabel}</span>
                      <input
                        type="text"
                        name="kid-name"
                        value={kidName}
                        onChange={(e) => changeName(bannerTypeable(e.target.value))}
                        onPaste={pasteFitted(BANNER_NAME_MAX_CHARS, changeName)}
                        onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                        placeholder={buyer.namePlaceholder}
                        maxLength={BANNER_NAME_MAX_CHARS}
                        autoComplete="off"
                        className="msf-input msf-caps"
                      />
                    </label>
                  </div>
                  </div>
                </section>
              </div>
              {/* THE PINNED PREVIEW (phones). "I can't see the design because I
                  scroll" — Bill. The frame sticks under the header while the
                  intake, the tray, the colours and the editor scroll beneath it, so
                  every tap lands where the parent can see it. Only the frame and one
                  status line are pinned; nothing pinned sits over a control, because
                  everything else scrolls UNDER the dock rather than beside it.

                  It runs nearly edge to edge (an 8px gutter, wider only where a
                  notch or rounded corner needs it) — the frame is the product, and
                  on a 390px phone every pixel of width is a pixel of badge.

                  Desktop pins the whole column instead (`lg:sticky` on the parent)
                  and this is static there. */}
              <div
                ref={dockRef}
                className="msf-dock sticky top-[var(--ff-header-h,0px)] z-30 -mx-4 pt-2 pb-0.5 pl-[max(8px,env(safe-area-inset-left))] pr-[max(8px,env(safe-area-inset-right))] max-lg:bg-[var(--ff-room,var(--ff-canvas))] max-lg:shadow-[0_8px_14px_-10px_rgba(0,0,0,0.6)] lg:static lg:z-auto lg:mx-0 lg:p-0"
              >
              {/* THE STAGE. `relative` MUST stay: the frame-side ArmedBanner is
                  absolutely positioned against this element. */}
              <div
                className="ff-stage ff-stage-cap relative mx-auto w-full"
                style={
                  {
                    "--ff-frame-aspect": frameAspect,
                    // The full room, and SEPARATELY how much of it the frame
                    // yields while editing. Kept as two values so CSS can decide
                    // whether the yield is needed at all — on a tall window both
                    // fit and the frame should not move. See .ff-stage-cap.
                    // The intake shares the pinned desktop column, ABOVE the
                    // stage, so its measured height comes out of the room too —
                    // without it the frame's bottom banner hung off a laptop screen.
                    // (A phone caps the stage in CSS and ignores this.)
                    "--ff-stage-full": `calc(100vh - ${STAGE_VIEWPORT_RESERVE_PX + intakeH}px)`,
                    "--ff-share-editing": editorOpen ? STAGE_EDITING_SHARE : 1,
                  } as React.CSSProperties
                }
              >
                {/* Desktop: the callout floats over the plate. On a phone that
                    covered the middle side badges — the very targets — so there it
                    moves to the status line under the frame instead. */}
                <div className="hidden lg:contents">
                  <ArmedBanner placement="frame" />
                </div>
                <FrameCanvas
                  ref={canvasRef}
                  frameConfig={frameConfig}
                  slots={slots}
                  bottomBar={bottomBar}
                  qrCode={qrCode}
                  plateState={plateState}
                  // The kit's own plate while the picker is on its state, else the
                  // school stock plate — never the FESTIVE stock photo.
                  plateImageOverride={schoolPlatePhoto(kit, plateState)}
                  overSlotId={overSlotId}
                  snappetPreview={snappetPreview}
                  bannerPreview={bannerPreview}
                />
              </div>
              {/* The phone's pinned STATUS LINE: the armed-tile callout when a
                  tile is armed, the how-to otherwise. One fixed-height slot, so
                  arming a tile never pushes the tray the parent just tapped. */}
              <div className="msf-dock-status flex min-h-11 items-center justify-center lg:hidden">
                {armed ? (
                  <ArmedBanner placement="dock" />
                ) : (
                  <p className="ff-stage-hint msf-dock-hint !m-0">Tap a badge or a banner on the frame to change it.</p>
                )}
              </div>
              </div>
              {!editorOpen && (
                <p className="ff-stage-hint hidden lg:block">
                  Click a badge or a banner on the frame to change it.
                </p>
              )}
            </div>
            {/* The editor's OWN scroll pane on a desktop. `min-h-0` is load-bearing:
                a flex child defaults to `min-height: auto`, which refuses to shrink
                below its content, and the pane would push the column past the
                viewport instead of scrolling. `-mx-1 px-1` keeps panel focus rings
                from being shaved off by the overflow.

                On a phone it sits DIRECTLY under the pinned frame (order-1, before
                the intake): tapping a banner opens its editor right where the eye
                already is, and the effect above scrolls it into view when the tap
                came from further down the page. */}
            <div
              ref={editorRef}
              className="msf-editor order-1 min-w-0 relative z-10 lg:order-none lg:min-h-0 lg:flex-1 lg:overflow-y-auto lg:-mx-1 lg:px-1"
            >
              <SectionEditor schoolCrest={kit?.marks?.crest} mascot={kit?.mascot} />
            </div>
          </div>
        </main>
      </DndProvider>

      {/* The hover LOUPE was mounted HERE and is switched off — it read as clunky in
          use. `components/frame/FrameLoupe.tsx` is kept and working; its header
          carries the two constraints that are expensive to rediscover (it must be a
          sibling of DndProvider, and it must track a wrapper around FrameCanvas
          rather than the padded stage) and the exact block to paste back. */}

      {/* Re-crop flow for an image-snappet resized to a non-matching aspect. Sits at
          the builder root (not inside SectionEditor) because a resize can happen from
          a snappet selected on the canvas with no section open. Renders nothing until
          a resize requests it. */}
      <SnappetRecropModal />

      {sendSheet && (
        <SendDesignSheet
          preview={sendSheet.rendered?.previewPng ?? null}
          renderFailed={sendSheet.failed}
          initialFor={buyerId}
          sending={submitting}
          error={sendSheet.error}
          savedOnError={sendSheet.saved}
          offerLinkEmail={offerLinkEmail}
          personName={intake?.name?.trim() || null}
          onSend={(contact, opts) => void handleSubmit(contact, opts)}
          onClose={closeSend}
        />
      )}

      {proof && (
        <ProofSheet
          proof={proof.image}
          code={proof.saved.code}
          revision={proof.saved.revision}
          lettering={proof.lettering}
          busy={buying}
          error={proof.error}
          giftTo={checkout === "staff" ? null : kit?.shortName ?? null}
          pilot={checkout==="staff"}
          onApprove={(giftCents) => void approveAndPay(giftCents)}
          onClose={() => setProof(null)}
        />
      )}

      {/* Floating size control for the selected tile/snappet — grow/shrink any placed
          tile (photos re-crop on aspect change). Portaled to <body> internally. */}
      <SnappetSizeControl />

      {/* The second rights door — see `artworkRightsSettled`. Accepting resumes the
          submit it interrupted, so the parent taps once and the order goes. */}
      {rightsFor && (
        <UploadRightsGate
          onAccept={() => {
            const what = rightsFor;
            acceptArtworkRights();
            setRightsFor(null);
            if (what === "submit") void openSend();
            else void handleBuy();
          }}
          onCancel={() => setRightsFor(null)}
        />
      )}
    </div>
  );
}

// Wrapper that owns the ISOLATED school store and provides it to the builder. It
// MUST sit above SchoolDesigner so that component's top-level store hooks read the
// school store (not /build's). The store is created once on the client (lazy
// useState init) with its OWN persist key, so it never touches /build's design.
export function SchoolBuilder({
  kit,
  hero,
  variant,
  brandScan,
  operatorTools = false,
  frameConfig = schoolVariant(variant).config,
  offerLinkEmail = false,
  productionSendPaused=false,
  checkout,
}: {
  kit?: SchoolKit;
  hero?: React.ReactNode;
  /** Show the website scanner FOR THIS SCHOOL. Set by /s/<slug> on a thin kit —
   *  the one case where we know which school it is and not what colour it is. */
  brandScan?: { slug: string; heading?: string; blurb?: React.ReactNode };
  /**
   * WHICH FRAME this builder is: the geometry, its preset layouts, and the persist
   * key's namespace, all from one record (data/school-variants). Absent = the live
   * frame, byte for byte. A fork route names its variant and nothing else.
   */
  variant?: SchoolVariantId;
  /** The production print-file export (lab routes only). See SchoolDesigner. */
  operatorTools?: boolean;
  /** Override the variant's geometry. Tests and the odd experiment only; a route
   *  should name a variant. */
  frameConfig?: typeof SCHOOL_FRAME_CONFIG;
  /** Offer "Email me a link" on the send sheet — see SchoolDesigner. */
  offerLinkEmail?: boolean;
  /** Who may Buy — see SchoolDesigner. */
  productionSendPaused?: boolean;
  checkout?: SchoolCheckoutAccess;
}) {
  const { presets } = schoolVariant(variant);
  // The store is configured by `schoolStoreOptions` (data/school-store.ts): the
  // frame geometry the store OWNS, the school-only persist migration, and the
  // kit's initial-state seeds. The node renders build their stores from the same
  // function, so a sample cannot seed a frame the builder would not.
  //
  // The persist key is scoped by variant and kit: a family with kids at two
  // schools holds two designs, and /lab/school's original key is untouched.
  const persistKey = [SCHOOL_PERSIST_KEY, variant, kit?.slug].filter(Boolean).join(":");
  const [store] = useState(() => createDesignStore(persistKey, schoolStoreOptions({ kit, variant, frameConfig })));
  return (
    <DesignStoreProvider store={store}>
      <SchoolDesigner
        kit={kit}
        hero={hero}
        presets={presets}
        brandScan={brandScan}
        operatorTools={operatorTools}
        persistKey={persistKey}
        variant={variant}
        offerLinkEmail={offerLinkEmail}
        productionSendPaused={productionSendPaused}
        checkout={checkout}
      />
    </DesignStoreProvider>
  );
}
