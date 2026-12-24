//! Guides G3: the Video & Audio Production pack, distilled from the approved
//! `niches/video-production` blueprint (Section 4). Every guide is a project's alone
//! ([`GuideScope::Project`]), cued only where a turn's words clearly
//! describe its work, and read on demand.

use crate::workflow_guides::{GuideScope, WorkflowGuide};

/// The Video & Audio Production guides, in order.
pub const GUIDES: &[WorkflowGuide] = &[
    WorkflowGuide {
        id: "video.preprod-board",
        title: "Video brief, script and storyboard",
        scope: GuideScope::Project,
        when: "Planning a video: brief, script, storyboard or shot list",
        keywords: &["storyboard", "shot list", "video brief", "video script", "script lock", "animatic", "preproduction", "likeness consent", "beat sheet"],
        veto_terms: &["xcode", "uikit", "interface builder"],
        body: "Agree the audience action, formats, runtime, budget, accessibility needs and rights first. Unknown rights block use.\n\
              \n\
              - Script: read it aloud with pauses and time it. Lock wording, pronunciation notes and the revision; keep scratch audio separate from the locked script.\n\
              - Board: one beat per row with shot ID, in and out points, line, framing, motion, handles, transition and a proof still. Check the total duration including overlaps and transitions.\n\
              - Continuity: approve reference frames, palette, lighting, screen direction and exclusions before any shot is made.\n\
              - People: record likeness and voice consent, territories and expiry for each person. A forwarded clip is not permission.\n\
              - Split the work: one Task per shot or language, each with its input revision, acceptance check and owner; one editor assembles each cut.\n\
              - Changes: a script change reopens the affected beats and narration, not the whole board.\n\
              - Decisions go to a Discussion; the locked script and the board are Deliverables.\n\
              \n\
              Return the locked script revision, the beat table, open rights questions and the next dependency.",
    },
    WorkflowGuide {
        id: "video.shots-picture-lock",
        title: "Shot renders and picture lock",
        scope: GuideScope::Project,
        when: "Rendering shots, conforming a cut or locking picture for a master",
        keywords: &["picture lock", "silent master", "shot render", "video master", "vfx", "rotoscope", "remotion", "color grade"],
        veto_terms: &["game engine", "shader"],
        body: "Make shots in parallel, one writer per shot, against the locked board.\n\
              \n\
              - Test a still first. Record settings, cost, seed and model; freeze the selected output bytes, not just the seed.\n\
              - Programmatic scenes (Remotion, Motion Canvas, Blender): pin inputs and fonts, drive time by frame number, and compare out-of-order seek(frame) renders with in-order ones.\n\
              - Accept authorized renders only; never run scripts embedded in imported files.\n\
              - Conform: one conformer checks VFX seams, alpha, color transforms, first and last frames and every cut at plus or minus one frame, corners at 2x, and playback at full speed.\n\
              - Masters: verify duration, frame rate and resolution, and confirm the requested 4K and 1080p silent masters carry no audio track. Hash both masters and the cue sheet.\n\
              - Picture lock is a recorded decision: later recuts invalidate dependent timings, captions and approvals.\n\
              - Paid generation needs its own spend Ask; record per-attempt cost and receipts.\n\
              \n\
              Return the master hashes, conform notes, open shot blockers and the next dependency.",
    },
    WorkflowGuide {
        id: "video.sound-mux-qa",
        title: "Narration, sound mix and mux QA",
        scope: GuideScope::Project,
        when: "Recording narration, mixing sound, or muxing and checking an export",
        keywords: &["sound mix", "audio mix", "narration", "voiceover", "loudness", "lufs", "true peak", "ffmpeg stream copy", "mux", "lip sync", "final mix", "audio stems"],
        veto_terms: &["gorilla mux", "tmux", "stdio"],
        body: "Record narration as continuous takes and fix timing by moving pauses, never syllables. If a line will not fit, reopen the script.\n\
              \n\
              - Keep dialogue, room tone, licensed score and effects as separate stems with their sources and licenses.\n\
              - Mix: check ducking, mono fold-down, phone and headphone playback, integrated loudness and true peak against the destination target.\n\
              - Mux: map the approved tracks explicitly. Use video stream copy when codecs allow, then compare elementary stream payloads and presentation timestamps in a common time base; container hashes differ by design.\n\
              - Only copied picture is guaranteed untouched: label any audio encode and recheck every transcoded derivative.\n\
              - QA: decode each export and verify sync at head, middle and tail, track layout, captions, crops, rights and metadata, plus every earlier blocker.\n\
              - A narration change reopens the mix, affected captions and the mux, not locked picture.\n\
              - Sign-off: raise an owner Inbox Ask on the exact final hashes, then pin the final Deliverable in a Notice. Upload, visibility and publication are separate Asks.\n\
              \n\
              Return export hashes, the QA table, open issues and what is waiting on approval.",
    },
    WorkflowGuide {
        id: "video.podcast-edit",
        title: "Podcast edit and audio mastering",
        scope: GuideScope::Project,
        when: "Editing a podcast episode, its transcript, chapters or show notes",
        keywords: &["podcast", "podcast episode", "episode show notes", "chapter markers", "audio mastering", "room tone", "isolated mic", "descript"],
        veto_terms: &["podcast app", "podcast player"],
        body: "Keep the isolated original recordings untouched and edit copies.\n\
              \n\
              - Transcript: produce a timed transcript first and flag uncertain words, overlaps and speaker changes for review. Never infer identity or invent quotes.\n\
              - Selects: make cuts reversible, as ranges against the originals, so any edit can be undone or retimed.\n\
              - Listen through every join at full speed; check breaths, room tone and level jumps rather than trusting the waveform.\n\
              - Mix and master to the destination loudness target; keep a listening copy separate from the master.\n\
              - Deliverables: master, listening copy, chapters, cleaned transcript, show notes and RSS metadata, all from the same revision.\n\
              - Review: ask the host to check specific sample ranges rather than the whole episode, and log each fix to its timestamp.\n\
              - No picture lock is needed; a change to selects invalidates only the timings after it.\n\
              - Publishing to a feed or host is its own Inbox Ask naming the exact files and release time.\n\
              \n\
              Return the episode revision, open review ranges and what is waiting on approval.",
    },
    WorkflowGuide {
        id: "video.shorts-localization",
        title: "Shorts and caption localization",
        scope: GuideScope::Project,
        when: "Cutting vertical shorts or translating and retiming captions",
        keywords: &["youtube shorts", "short form video", "vertical video", "reframe", "reels", "tiktok", "caption localization", "caption timing", "subtitle timing", "subtitle translation", "srt", "vtt", "dubbing"],
        veto_terms: &["parser", "share button", "video player"],
        body: "Plan each short from its source range and keep enough context that the excerpt stays honest.\n\
              \n\
              - Record the source in and out points for every clip so recuts and rights trace back.\n\
              - Reframe per aspect ratio; never blind-center crop over faces, hands, products or titles. Check platform overlay safe areas for the actual destination.\n\
              - Captions: retime against the actual speech, not the script. Keep line length, reading speed and line breaks within the destination's limits.\n\
              - Localization: a fluent reviewer checks names, terminology, speaker labels, right-to-left text and line breaks for each language.\n\
              - Test sidecar captions (SRT, VTT) and burned-in captions separately for each locale, aspect ratio and destination.\n\
              - A recut makes dependent captions and approvals stale until they are relinked.\n\
              - Paid dubbing or voice cloning needs recorded consent and a separate spend Ask.\n\
              - Posting or scheduling each clip is an Inbox Ask naming the clip, account and time.\n\
              \n\
              Return the clip table with source ranges, caption status per locale and open blockers.",
    },
];

/// A turn describing each guide's work, and the guide it is cued.
#[cfg(test)]
pub(super) const CUES: &[(&str, &str)] = &[
    // Guides G3 Review 2 m1: a player said of the work itself.
    ("Check the caption timing in the player and fix the SRT", "video.shorts-localization"),
    ("Write the video script and storyboard for the 60 second launch film", "video.preprod-board"),
    ("Turn this brief into a shot list with durations", "video.preprod-board"),
    ("Draft a video brief for the onboarding explainer", "video.preprod-board"),
    ("Render shots 4 to 9 in Remotion before picture lock", "video.shots-picture-lock"),
    ("Export the 4K silent master after picture lock", "video.shots-picture-lock"),
    ("Color grade the VFX shots before the conform", "video.shots-picture-lock"),
    ("Mix the narration under the score and hit -14 LUFS", "video.sound-mux-qa"),
    ("Mux the final mix into the 4K master with stream copy", "video.sound-mux-qa"),
    ("Check lip sync and loudness on the exported film", "video.sound-mux-qa"),
    ("Edit this week's podcast episode and write the show notes", "video.podcast-edit"),
    ("Add chapter markers and master the podcast audio", "video.podcast-edit"),
    ("Clean up room tone between the isolated mic tracks", "video.podcast-edit"),
    ("Cut three YouTube Shorts from the keynote", "video.shorts-localization"),
    ("Translate the captions to Arabic and fix the subtitle timing", "video.shorts-localization"),
    ("Reframe the demo as vertical video for Reels and TikTok", "video.shorts-localization"),
];

/// A turn a guide's words fit, yet one of its veto terms rules it out.
#[cfg(test)]
pub(super) const VETOED: &[(&str, &str)] = &[
    ("The storyboard in Xcode has broken constraints after the animatic import", "video.preprod-board"),
    ("Our game engine VFX shader stutters on remotion", "video.shots-picture-lock"),
    ("Split the tmux pane and route mux logs from the narration service", "video.sound-mux-qa"),
    ("Build the podcast player screen for each podcast episode", "video.podcast-edit"),
    ("Write a parser for SRT and VTT files", "video.shorts-localization"),
];

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workflow_guides::{match_in, validate_guides, BODY_MOST};

    fn never(_: &WorkflowGuide) -> bool {
        false
    }

    #[test]
    fn the_pack_is_five_valid_project_guides_of_practical_length() {
        assert_eq!(validate_guides(GUIDES), Ok(()));
        assert_eq!(GUIDES.len(), 5);
        for g in GUIDES {
            assert!(g.id.starts_with("video."), "{}", g.id);
            assert_eq!(g.scope, GuideScope::Project, "{}", g.id);
            assert!((900..=BODY_MOST).contains(&g.body.len()), "{}: {} bytes", g.id, g.body.len());
            assert!(!g.veto_terms.is_empty(), "{}: a veto keeps it from look-alike work", g.id);
        }
    }

    #[test]
    fn each_guide_is_cued_by_its_own_work_and_never_at_home() {
        for g in GUIDES {
            assert!(CUES.iter().any(|(_, id)| *id == g.id), "{}: no turn cues it", g.id);
            assert!(VETOED.iter().any(|(_, id)| *id == g.id), "{}: no turn is vetoed", g.id);
        }
        for (turn, id) in CUES {
            assert_eq!(match_in(GUIDES, turn, false, &never).map(|g| g.id), Some(*id), "{turn}");
            assert_eq!(match_in(GUIDES, turn, true, &never), None, "a project's guide never reaches Home: {turn}");
        }
    }

    #[test]
    fn a_veto_term_rules_its_guide_out() {
        for (turn, id) in VETOED {
            let guide = *GUIDES.iter().find(|g| g.id == *id).expect("a guide of this pack");
            let open = WorkflowGuide { veto_terms: &[], ..guide };
            assert_eq!(match_in(&[open], turn, false, &never).map(|g| g.id), Some(*id), "the premise: its words fit {turn:?}");
            assert_eq!(match_in(&[guide], turn, false, &never), None, "{turn}");
        }
    }

    #[test]
    fn everyday_engineering_and_chat_cue_nothing() {
        for turn in super::super::EVERYDAY {
            assert_eq!(match_in(GUIDES, turn, false, &never).map(|g| g.id), None, "{turn}");
        }
    }
}
