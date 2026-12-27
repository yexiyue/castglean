"""Run the draft SQL against synthetic events only. No host, SDK or network.

Use integer milliseconds for elapsed windows. The fixed UTC+8 offset only
applies to calendar grouping and return days. Quantiles test gates and groups,
not the online estimator.
"""
import json
from pathlib import Path
import re
import sqlite3
import subprocess
import unittest

DASHBOARD = json.loads(subprocess.check_output(["node", Path(__file__).with_name("dashboard.mjs")]))
NOW = 50 * 86400
WINDOW = 168 * 3600
START = NOW - WINDOW
DAY = 86400
MODEL = "qwen/1.7b-base"
OTHER = "voxcpm/2b-q8_0"
HOST_EVENTS = {
    "voice_created", "voice_clone_applied", "voice_clone_synthesis_completed",
    "voice_clone_listening_started", "voice_clone_listening_milestone",
    "voice_clone_reused", "voice_clone_attribution_checked",
}
DIAGNOSTICS = json.loads(subprocess.check_output([
    "node", Path(__file__).with_name("dashboard.mjs"), "--diagnostics",
]))
QUERIES = {(chart["key"], row["series"]): row["source"]["query"]
           for chart in DASHBOARD["charts"] + DIAGNOSTICS["charts"] for row in chart["queries"]}


class MinIf:
    def __init__(self):
        self.value = None

    def step(self, value, condition):
        if condition and (self.value is None or value < self.value):
            self.value = value

    def finalize(self):
        return self.value


class CountIf:
    def __init__(self):
        self.count = 0

    def step(self, condition):
        self.count += int(bool(condition))

    def finalize(self):
        return self.count


class PercentileIf:
    def __init__(self):
        self.values = []

    def step(self, fraction, value, condition):
        if condition:
            self.fraction = fraction
            self.values.append(value)

    def finalize(self):
        if not self.values:
            return None
        return sorted(self.values)[int(self.fraction * (len(self.values) - 1))]


def shanghai_day(ts, zone):
    if zone != "Asia/Shanghai":
        raise ValueError("unexpected calendar timezone")
    return (ts + 8 * 3600000) // (DAY * 1000) if ts is not None else None


class VerifyWindow(unittest.TestCase):
    def setUp(self):
        self.db = sqlite3.connect(":memory:")
        self.addCleanup(self.db.close)
        self.db.row_factory = sqlite3.Row
        self.db.create_aggregate("minIf", 2, MinIf)
        self.db.create_aggregate("countIf", 1, CountIf)
        self.db.create_aggregate("percentile_if", 3, PercentileIf)
        self.db.create_function("dateDiff", 3, lambda unit, start, end:
                                end // 1000 - start // 1000 if end is not None else None)
        self.db.create_function("now", 0, lambda: NOW * 1000)
        self.db.create_function("is_null_value", 1, lambda value: value is None)
        self.db.create_function("toNullable", 1, lambda value: value)
        self.db.create_function("isNotNull", 1, lambda value: value is not None)
        self.db.create_function("toDate", 2, shanghai_day)
        self.db.execute("CREATE TABLE events(distinct_id TEXT, timestamp INTEGER, event TEXT, payload TEXT)")

    def add(self, install, at, name, **props):
        data = dict(analytics_schema=2, clone_schema=1,
                    source="rust_host" if name in HOST_EVENTS else "web_frontend")
        if name == "voice_created" and props.get("kind") == "clone":
            data["backend"] = "imported"
        data.update(props)
        self.db.execute("INSERT INTO events VALUES(?,?,?,?)", (install, round(at * 1000), name, json.dumps(data)))

    def create(self, install, at, **overrides):
        fields = dict(kind="clone", first_in_cohort=True, cohort_reopened=False,
                      save_path="direct", source_kind="mic", entry="library", processed=False)
        self.add(install, at, "voice_created", **(fields | overrides))

    def draft(self, **overrides):
        fields = dict(source_kind="file", last_stage="played", processed=False, reverted=False,
                      preview_played=True, outcome="cancelled", asr_used=False, asr_edited=False,
                      recommended_offered=False, recommended_accepted=False, retry_bucket="0",
                      feedback_given=False, model_changed=False, first_attempt_accepted=False,
                      applied_operations=dict(trim=False, dc=False, normalize=False))
        self.add("a", START, "voice_clone_attempt_ended", **(fields | overrides))

    def run_chart(self, key, series):
        sql = QUERIES[key, series].replace("INTERVAL 30 DAY", str(30 * DAY * 1000))
        sql = re.sub(r"INTERVAL (\d+) HOUR", lambda m: str(3600000 * int(m[1])), sql)
        sql = re.sub(r"properties\.(\w+)", r"json_extract(payload,'$.\1')", sql)
        sql = sql.replace("isNull(", "is_null_value(").replace("count()", "count(*)")
        sql = re.sub(r"uniqExact\((\w+)\)", r"count(DISTINCT \1)", sql)
        sql = re.sub(r"quantileIf\(([0-9.]+)\)\(", r"percentile_if(\1,", sql)
        return [dict(row) for row in self.db.execute(sql)]

    def test_maturity_replay_other_voice_and_boundary(self):
        for person in ("a", "b", "c"):
            for _ in range(2):
                self.add(person, START, "voice_created", kind="clone", first_in_cohort=True)
        self.add("new", NOW - 60, "voice_created", kind="clone", first_in_cohort=True)
        self.add("old", START, "voice_created", kind="clone")
        self.add("other", START, "voice_created", kind="design", first_in_cohort=True)
        for scope in ("first", "any"):
            for _ in range(2):
                self.add("a", START, "voice_clone_listening_started", scope=scope)
                self.add("a", START + 301, "voice_clone_listening_milestone", scope=scope)
        self.add("b", START + 20, "voice_clone_listening_started", scope="any")
        self.add("c", START + 10, "voice_clone_preview_played")
        self.add("c", START - 1, "voice_clone_listening_started", scope="first")
        self.add("c", START + WINDOW, "voice_clone_listening_started", scope="first")
        rows = self.run_chart("K1", "cohorts")
        self.assertEqual([sum(r[k] for r in rows) for k in
                          ("mature", "first_play_installs", "any_play_installs", "first_five_installs", "pending")],
                         [3, 1, 2, 1, 1])
        self.add("x", START - 60, "voice_created", kind="clone", first_in_cohort=True)
        self.add("x", NOW - 60, "voice_clone_listening_started", scope="first")
        self.assertEqual(sum(r["first_play_installs"] for r in self.run_chart("K1", "cohorts")), 1)

    def test_exact_half_open_window_and_creation_date(self):
        # UTC 16:00 is the Shanghai date boundary. Even "later" can be
        # within 168 hours. Never use the calendar bucket as a duration.
        t0 = START - 8 * 3600 - 0.001
        for who, delta in [("early", -0.001), ("start", 0), ("last", WINDOW - 0.001),
                           ("end", WINDOW), ("late", WINDOW + 0.001)]:
            self.add(who, t0 + delta, "voice_clone_listening_started", scope="first",
                     day_bucket="later" if delta > DAY else "d0")
            self.create(who, t0)
        self.create("mature", START)
        self.create("pending", START + 0.001)
        self.add("pending", START + 1, "voice_clone_listening_started", scope="first")
        self.create("fresh", NOW - 1)
        for key, series in (("K1", "cohorts"), ("F5", "steps"), ("D1", "cohorts")):
            rows = self.run_chart(key, series)
            self.assertEqual([(r["start_day"], r["mature"], r["pending"]) for r in rows],
                             [(42, 5, 0), (43, 1, 1), (50, 0, 1)])
        before, after, pending = self.run_chart("K1", "cohorts")
        self.assertEqual((before["first_play_installs"], before["first_play_rate"]), (2, 0.4))
        self.assertEqual(after["first_play_rate"], 0)
        self.assertIsNone(pending["first_play_rate"])
        self.assertIsNone(self.run_chart("F5", "steps")[-1]["played_rate"])

    def test_first_eligible_install_across_history_and_reopening(self):
        # A repeat inside the report must not replace a first outside it.
        self.create("old", START, cohort_reopened=True)
        self.create("old", NOW - 30 * DAY - 0.001)
        self.create("a", START, cohort_reopened=True)
        self.create("a", START - DAY)
        self.create("a", START - DAY)
        self.add("a", START + 1, "voice_clone_listening_started", scope="first")
        self.create("b", START - DAY, cohort_reopened=True)
        self.add("b", START, "voice_clone_listening_started", scope="first")
        self.create("unknown", NOW - 30 * DAY, cohort_reopened=None)
        for index, props in enumerate([
            {"kind": "design"}, {"kind": "official"}, {"backend": "official"},
            {"first_in_cohort": False}, {"first_in_cohort": None}, {"analytics_schema": 1},
            {"clone_schema": None}, {"source": "web_frontend"},
        ]):
            self.create(f"ineligible-{index}", START, **props)
        self.create("", START)
        self.create(None, START)
        for key, series in (("K1", "cohorts"), ("F5", "steps"), ("D1", "cohorts")):
            rows = self.run_chart(key, series)
            self.assertEqual([(r["start_day"], r["cohort_reopened"], r["mature"]) for r in rows],
                             [(20, None, 1), (42, 0, 1), (42, 1, 1)])
        _, initial, reopened = self.run_chart("K1", "cohorts")
        self.assertEqual((initial["first_play_installs"], reopened["first_play_installs"]), (0, 1))
        d = self.run_chart("D1", "cohorts")[1]
        self.assertEqual((d["multiple_marker_installs"], d["same_time_excess"], d["multiple_start_times"]),
                         (1, 1, 1))
        self.assertEqual(self.run_chart("D1", "signals")[0]["subsequent_cohort"], 1)
        row = self.run_chart("D1", "creation")[0]
        self.assertEqual((row["missing_first"], row["missing_install"], row["subsequent"]), (1, 2, 1))

    def test_first_any_book_chapter_and_calendar_return(self):
        t0 = START - DAY
        midnight = t0 + 16 * 3600
        self.create("both", t0)
        self.create("later", t0)
        self.create("later", t0 + 1, first_in_cohort=False)
        self.add("both", t0 + 1, "voice_clone_applied", first_in_cohort=True)
        self.add("both", t0 + 2, "voice_clone_synthesis_completed", first_in_cohort=True)
        for who, scope in (("both", "first"), ("both", "any"), ("later", "any")):
            self.add(who, midnight - 1, "voice_clone_listening_started", scope=scope)
            for _ in range(2):
                self.add(who, midnight, "voice_clone_reused", scope=scope, reuse="return_day")
                self.add(who, midnight + 1, "voice_clone_reused", scope=scope, reuse="book")
            self.add(who, midnight + 301, "voice_clone_listening_milestone", scope=scope)
        self.add("later", midnight + 2, "voice_clone_reused", scope="any", reuse="chapter")
        row = self.run_chart("K1", "cohorts")[0]
        for metric in ("play", "five", "returned", "cross_book"):
            self.assertEqual(row[f"first_{metric}_rate"], 0.5)
            self.assertEqual(row[f"any_{metric}_rate"], 1)
        self.assertEqual((row["first_cross_chapter_installs"], row["any_cross_chapter_installs"]), (0, 1))
        self.assertEqual(self.run_chart("F5", "steps")[0]["returned_installs"], 1)
        signals = self.run_chart("D1", "signals")
        self.assertEqual(sum(s["repeated_in_window"] for s in signals), 6)

    def test_funnel_requires_same_first_voice_and_order_not_required_by_value(self):
        t0 = START - DAY
        for who in ("missing", "reversed", "second", "no_flag", "late"):
            self.create(who, t0)
            if who != "missing":
                self.add(who, t0 + 2, "voice_clone_applied", first_in_cohort=who != "second")
            self.add(who, t0 + (1 if who == "reversed" else 3), "voice_clone_synthesis_completed",
                     first_in_cohort=None if who == "no_flag" else True)
            self.add(who, t0 + 4, "voice_clone_listening_started", scope="first")
            self.add(who, t0 + DAY, "voice_clone_reused", scope="any", reuse="return_day")
            self.add(who, t0 + WINDOW, "voice_clone_reused", scope="first", reuse="return_day")
        row = self.run_chart("F5", "steps")[0]
        self.assertEqual([row[f"{key}_installs"] for key in ("applied", "generated", "played", "returned")],
                         [3, 1, 1, 0])
        self.assertEqual(self.run_chart("K1", "cohorts")[0]["first_play_installs"], 5)

    def test_unknown_coverage_orphans_and_missing_are_distinct(self):
        t0 = START - DAY
        self.create("a", t0)
        self.add("a", t0, "voice_clone_attribution_checked")
        self.assertIsNone(self.run_chart("D1", "coverage")[0]["unknown_rate"])
        for value in ("matched", "other", "unknown", "unknown"):
            self.add("a", t0 + 1, "voice_clone_attribution_checked", coverage=value)
        row = self.run_chart("D1", "coverage")[0]
        self.assertEqual([row[k] for k in ("observations", "checks", "unknown", "missing_or_invalid",
                                           "unknown_rate")], [5, 4, 2, 1, 0.5])
        self.add("a", t0 + 1, "listening_started", clone_schema=None)
        self.add("a", t0 + 2, "listening_milestone", minutes=5, clone_schema=None)
        self.add("a", t0 + 3, "voice_clone_listening_started")
        for who, at in [("orphan", t0), ("a", t0 - 1), ("a", t0 + WINDOW)]:
            self.add(who, at, "voice_clone_listening_started", scope="first")
        rows = self.run_chart("D1", "signals")
        self.assertEqual([sum(r[k] for r in rows) for k in ("missing_start", "expired",
                          "invalid_scope_or_reuse", "in_window_installs")], [2, 1, 1, 0])
        row = self.run_chart("K1", "cohorts")[0]
        self.assertEqual((row["mature"], row["first_play_installs"], row["any_five_installs"]), (1, 0, 0))

    def test_arrival_preview_and_cancelled_attempts(self):
        for offset, name in enumerate(("setup_voice_options_viewed", "setup_voice_action_selected", "setup_completed")):
            self.add("a", START+offset, name, action="create_voice", first_run=True)
        self.add("a", START+3, "$pageview", route_template="/voices/new")
        self.assertEqual(self.run_chart("A1", "create_voice")[0]["arrived_installs"],0)
        self.add("a", START+4, "setup_voice_destination_viewed", action="create_voice", first_run=True)
        self.assertEqual(self.run_chart("A1", "create_voice")[0]["arrived_installs"],1)
        self.add("a", START+5, "voice_reference_ready")
        self.add("a", START+6, "voice_clone_preview_requested", model=MODEL, retry=False)
        for offset, outcome in enumerate(("failed","cancelled","success")):
            event = "completed" if outcome=="success" else "failed"
            self.add("a", START+7+offset, "voice_clone_preview_"+event, outcome=outcome,model=MODEL,device="Cpu")
        self.add("a", START+10, "voice_clone_preview_played")
        self.add("a", START+11, "voice_created", kind="clone",save_path="previewed")
        self.assertEqual(self.run_chart("F4", "preview")[0]["saved_installs"],1)
        self.assertEqual(self.run_chart("F4", "direct")[0]["saved_installs"],0)
        results=self.run_chart("M1", "results")[0]
        self.assertEqual([results[key] for key in ("successes","failures","cancelled","eligible")],[1,1,1,2])

    def test_completed_mic_replacements_are_not_preview_retries_or_file_drafts(self):
        self.draft(source_kind="file", retry_bucket="3_plus")
        self.draft(source_kind="mic", rerecord_bucket="1", retry_bucket="0", outcome="success")
        self.draft(source_kind="mic", rerecord_bucket="1", retry_bucket="2")
        self.draft(source_kind="mic", retry_bucket="1")
        rows = self.run_chart("Q1", "rerecords")
        self.assertEqual(sorted((r["drafts"], r["saved"]) for r in rows), [(1, 0), (2, 1)])

    def test_quality_and_feedback_denominators(self):
        for noisy in [True,False,None]:
            self.add("a", START, "voice_reference_quality_checked", source_kind="mic", noisy=noisy)
        check=self.run_chart("Q1","checks")[0]
        self.assertEqual([check[key] for key in ("checks","noise_checked","noisy")],[3,2,1])
        self.add("a", START, "voice_clone_feedback_submitted", rating="up", model=MODEL,
                 preferred_model=MODEL, compared_model=OTHER)
        self.add("a", START, "voice_clone_feedback_submitted",rating="up", model=MODEL, reason="similar")
        self.assertEqual(self.run_chart("M2","preferences")[0]["selections"],1)
        self.assertEqual(self.run_chart("M2","feedback")[0]["ratings"],1)

    def test_quality_per_check_and_eligible_draft_denominators(self):
        for quiet, noisy, clipped, silent in [(True, None, False, False), (False, True, None, False),
                                               (None, False, True, False)]:
            self.add("a", START, "voice_reference_quality_checked", source_kind="mic",
                     duration_bucket="3_10", quiet=quiet, noisy=noisy, clipped=clipped, silent=silent)
        self.add("b", START, "voice_reference_quality_checked", source_kind="file",
                 duration_bucket="unknown", noisy=None)
        checks = sorted(self.run_chart("Q1", "checks"), key=lambda row: row["checks"])
        self.assertIsNone(checks[0]["noisy_rate"])
        self.assertEqual(checks[1]["silent_rate"], 0)
        for flag in ("quiet", "clipped", "noisy"):
            self.assertEqual(checks[1][flag + "_rate"], 0.5)
        self.draft(recommended_offered=True, recommended_accepted=True)
        self.draft(recommended_offered=True, asr_used=True, asr_edited=True)
        self.draft(asr_used=True)
        self.draft(asr_used=True, recommended_offered=None)
        row = self.run_chart("Q1", "recommendations")[0]
        self.assertEqual([row[k] for k in ("drafts", "offered", "offered_missing", "accepted",
                          "accepted_rate", "recognized", "corrected", "corrected_rate")],
                         [4, 2, 1, 1, 0.5, 3, 1, 1/3])
        self.assertEqual(self.run_chart("Q1", "restarts"), [])
        for _ in range(2):
            self.add("a", START, "voice_recording_restarted")
        row = self.run_chart("Q1", "restarts")[0]
        self.assertEqual((row["restarts"], row["installs"]), (2, 1))

    def test_no_eligible_draft_is_not_a_zero_rate(self):
        self.draft(preview_played=False, last_stage="saved", outcome="success")
        row = self.run_chart("Q1", "recommendations")[0]
        self.assertEqual((row["offered"], row["recognized"]), (0, 0))
        self.assertIsNone(row["accepted_rate"])
        self.assertIsNone(row["corrected_rate"])
        self.assertEqual(self.run_chart("M2", "attempts"), [])
        self.draft(retry_bucket=None)
        row = self.run_chart("M2", "attempts")[0]
        self.assertEqual(row["feedback_rate"], 0)
        self.assertEqual(row["retried_missing"], 1)
        self.assertIsNone(row["retried_rate"])

    def test_processing_actions_and_draft_outcomes_stay_separate(self):
        for action, outcome in [("preview", "cancelled"), ("apply", "failed"),
                                ("apply", "success"), ("undo", "success")]:
            self.add("a", START, "voice_reference_processing_result", operation="trim",
                     action=action, outcome=outcome, elapsed_ms=0)
        self.assertEqual(len(self.run_chart("Q2", "operations")), 4)
        self.assertEqual(self.run_chart("Q2", "attempts"), [])
        self.draft(processed=True, reverted=True, outcome="success", last_stage="saved")
        self.draft(processed=True, reverted=True, preview_played=False, last_stage="edited")
        self.draft(processed=True, preview_played=None)
        groups = sorted(self.run_chart("Q2", "attempts"), key=lambda row: row["attempts"])
        self.assertEqual(groups[0]["heard_missing"], 1)
        self.assertIsNone(groups[0]["heard_rate"])
        self.assertEqual([groups[1][k] for k in ("attempts", "cancelled", "heard_rate", "saved_rate")],
                         [2, 1, 0.5, 0.5])

    def test_feedback_counts_drafts_and_only_explicit_distinct_pairs(self):
        self.draft(feedback_given=True, first_attempt_accepted=True, outcome="success", last_stage="saved")
        self.draft(model_changed=True, retry_bucket="3_plus")
        self.draft(preview_played=False, last_stage="requested", retry_bucket="1")
        for preferred, compared in [(MODEL, OTHER), (OTHER, MODEL), (MODEL, MODEL),
                                     (MODEL, None), (None, OTHER)]:
            self.add("a", START, "voice_clone_feedback_submitted", model=preferred or MODEL, rating="up",
                     preferred_model=preferred, compared_model=compared)
        self.add("a", START, "voice_clone_feedback_submitted", model=MODEL, rating="down", reason="noise")
        self.add("a", START, "voice_clone_feedback_submitted", model=MODEL, rating="up")
        self.assertEqual(len(self.run_chart("M2", "preferences")), 2)
        self.assertEqual(sum(r["ratings"] for r in self.run_chart("M2", "feedback")), 2)
        self.assertEqual(sum(r["drafts"] for r in self.run_chart("M2", "changes")), 3)
        row = self.run_chart("M2", "attempts")[0]
        self.assertEqual([row[k] for k in ("played", "feedback", "accepted", "cancelled")], [2, 1, 1, 1])
        for key in ("feedback", "accepted", "changed", "retried"):
            self.assertEqual(row[key + "_rate"], 0.5)
        self.draft(feedback_given=None)
        row = self.run_chart("M2", "attempts")[0]
        self.assertEqual(row["feedback_missing"], 1)
        self.assertIsNone(row["feedback_rate"])

    def test_two_models_retry_cancel_and_unobserved_plays(self):
        for model, retry, result in [(MODEL, False, "success"), (OTHER, False, "failed"),
                                     (OTHER, True, "success"), (OTHER, True, "cancelled")]:
            self.add("a", START, "voice_clone_preview_requested", model=model, device="Cpu",
                     text_kind="same", source_kind="mic", retry=retry)
            kind = "completed" if result == "success" else "failed"
            fields = {} if result == "success" else dict(reason="other" if result == "failed" else "interrupted")
            self.add("a", START + 1, "voice_clone_preview_" + kind, model=model,
                     outcome=result, elapsed_ms=40, device="Cpu", **fields)
        requests = self.run_chart("M1", "requests")
        self.assertEqual(sorted(row["attempts"] for row in requests), [1, 1, 2])
        a, b = sorted(self.run_chart("M1", "results"), key=lambda row: row["eligible"])
        self.assertEqual((a["eligible"], a["success_rate"]), (1, 1))
        self.assertEqual((b["eligible"], b["success_rate"], b["cancelled"]), (2, 0.5, 1))
        self.assertEqual(len(self.run_chart("M1", "reasons")), 2)
        self.assertEqual(sum(r["terminal_deficit"] for r in self.run_chart("D1", "preview_balance")), 0)
        self.assertEqual(self.run_chart("M2", "attempts"), [])
        self.add("b", START, "voice_clone_preview_failed", model=OTHER,
                 device="Metal", outcome="cancelled", reason="interrupted")
        row = min(self.run_chart("M1", "results"), key=lambda r: r["eligible"])
        self.assertIsNone(row["success_rate"])

    def test_preview_imbalance_not_netted_across_installations_or_devices(self):
        for who in ("a", "b", "c"):
            self.add(who, START, "voice_clone_preview_requested", model=MODEL, device="Cpu", retry=False)
        for who in ("a", "a", "d"):
            self.add(who, START + 1, "voice_clone_preview_completed", model=MODEL,
                     device="Cpu", outcome="success")
        self.add("c", START + 1, "voice_clone_preview_completed", model=MODEL,
                 device="Metal", outcome="success")
        self.add("b", START + 1, "voice_clone_preview_failed", model=MODEL, device="Cpu")
        cpu, metal = sorted(self.run_chart("D1", "preview_balance"), key=lambda r: -r["requested"])
        self.assertEqual([cpu[k] for k in ("requested", "ended", "terminal_deficit", "terminal_surplus",
                          "no_request_installs", "no_terminal_installs", "invalid_results")],
                         [3, 3, 2, 2, 1, 2, 1])
        self.assertEqual((metal["terminal_deficit"], metal["terminal_surplus"]), (0, 1))

    def test_first_play_timing_separate_from_generation_and_missing_values(self):
        for ms in (None, -1, 3600001, *range(19)):
            self.add("a", START, "voice_clone_preview_played", model=MODEL, device="Cpu",
                     elapsed_ms=ms, first_attempt=True, source_kind="mic")
        for _ in range(20):
            self.add("a", START, "voice_clone_preview_completed", model=MODEL, device="Cpu",
                     outcome="success", elapsed_ms=90)
        generated, played = sorted(self.run_chart("M1", "timing"), key=lambda r: r["samples"])
        self.assertEqual((generated["p50"], generated["p95"]), (90, 90))
        self.assertEqual((played["attempts"], played["missing_ms"], played["invalid_ms"]), (19, 1, 2))
        self.assertIsNone(played["p50"])
        self.add("a", START, "voice_clone_preview_played", model=MODEL, device="Cpu",
                 elapsed_ms=3600000, first_attempt=False, source_kind="mic")
        played = max(self.run_chart("M1", "timing"), key=lambda r: r["samples"])
        self.assertEqual((played["p50"], played["p95"]), (9, 18))

    def test_setup_nonselection_and_timing(self):
        for i in range(20):
            person = f"user-{i}"
            self.add(person, START, "setup_started", first_run=True)
            self.add(person, START + 3, "setup_skipped", first_run=True)
            self.add(person, START + 4, "setup_voice_options_viewed", first_run=True)
            if i > 0:
                self.add(person, START + 5, "setup_voice_action_selected", action="finish", first_run=True)
                self.add(person, START + 6, "setup_completed", action="finish", first_run=True)
            self.add(person, START + 7, "listening_started", clone_schema=None)
        self.add("return", START, "setup_started", first_run=False)
        counts = self.run_chart("A1", "choices")[0]
        self.assertEqual((counts["chosen_installs"], counts["unselected_installs"]), (19, 1))
        row = self.run_chart("A2", "timing")[0]
        self.assertEqual((row["mature"], row["skipped_p50_seconds"], row["started_p50_seconds"]), (20, 3, 7))
        self.assertIsNone(row["finished_p50_seconds"])

    def test_mic_denial_no_recording_and_source_boundary(self):
        for user in ("refused","accepted"):
            self.add(user, START, "voice_clone_source_selected", source_kind="mic")
            self.add(user, START+1, "voice_recording_permission_result",
                     status="granted" if user=="accepted" else "denied")
            self.add(user, START+2, "voice_recording_started")
            self.add(user, START+3, "voice_recording_completed", outcome="success")
            self.add(user, START+4, "voice_reference_ready", source_kind="file")
        row = self.run_chart("F2","mic")[0]
        self.assertEqual((row["mature"], row["recorded_installs"], row["confirmed_installs"]), (2, 1, 0))
        self.add("accepted", START+5, "voice_reference_ready", source_kind="mic")
        self.assertEqual(self.run_chart("F2","mic")[0]["confirmed_installs"], 1)

    def test_direct_entry_and_ordered_first_voice(self):
        self.add("a", START, "voice_creation_method_selected", method="clone", entry="project")
        self.assertEqual(self.run_chart("F1", "direct")[0]["installs"], 1)
        self.assertEqual(self.run_chart("F1", "library"), [])
        self.add("a", START, "voice_created", kind="clone", first_in_cohort=True)
        self.add("a", START+1, "voice_clone_applied", first_in_cohort=True)
        self.add("a", START+2, "voice_clone_synthesis_completed", first_in_cohort=True)
        self.add("a", START+3, "voice_clone_listening_started", scope="first")
        self.add("a", START+4, "voice_clone_reused", scope="first", reuse="return_day")
        self.assertEqual(self.run_chart("F5", "steps")[0]["returned_installs"], 0)
        self.add("a", START+DAY, "voice_clone_reused", scope="first", reuse="return_day")
        self.assertEqual(self.run_chart("F5", "steps")[0]["returned_installs"], 1)

    def test_timing_minimum_and_missing(self):
        for ms in [None, -1, 3600001, *range(1, 20)]:
            self.add("a", START, "voice_clone_preview_completed", model=MODEL,
                     outcome="success", device="Cpu", elapsed_ms=ms)
        row = self.run_chart("M1", "timing")[0]
        self.assertEqual((row["attempts"], row["p50"], row["p95"]), (19, None, None))
        self.add("a", START, "voice_clone_preview_completed", model=MODEL,
                 outcome="success", device="Cpu", elapsed_ms=20)
        row = self.run_chart("M1", "timing")[0]
        self.assertEqual((row["attempts"], row["p50"], row["p95"]), (20, 10, 19))

    def test_retry_and_version_coverage(self):
        for outcome in ("cancelled", "success"):
            self.add("a", START, "voice_clone_attempt_ended", source_kind="file",
                     processed=True, reverted=True, retry_bucket="3_plus", outcome=outcome)
        self.assertEqual(self.run_chart("Q2", "retries")[0]["saved"], 1)
        self.assertEqual(self.run_chart("Q2", "attempts")[0]["attempts"], 2)
        for schema in (None, 1):
            self.add("a", START, "voice_created", kind="clone", clone_schema=schema, app_version="test")
        self.add("a", START, "voice_reference_ready", source="web_frontend", source_kind="file")
        self.add("a", START, "voice_created", kind="clone", app_version="test", analytics_schema=1)
        self.assertEqual(self.run_chart("F3", "selection")[0]["ready_count"], 1)
        self.assertEqual(self.run_chart("D1", "paired")[0]["both_sources"], 1)
        row = self.run_chart("D1", "versions")[0]
        self.assertEqual((row["total"], row["covered"], row["installs"]), (3, 1, 1))
        self.assertEqual((row["missing_schema"], row["covered_rate"]), (1, 1/3))

    def test_creation_observations_are_optional_and_conditional(self):
        self.create("early", START, source_kind="file")
        self.create("direct", START, source_kind="file", retry_bucket="0", quality="unknown")
        self.create("unexpected", START, source_kind="file", rerecord_bucket="0",
                    first_attempt_accepted=True, selected_model="other")
        self.create("mic", START, save_path="previewed", quality="good",
                    rerecord_bucket="2", retry_bucket="0", first_attempt_accepted=True,
                    selected_model="qwen/0.6b-base")
        self.create("no-vote", START, save_path="previewed", first_attempt_accepted=False)
        for override in [dict(source="web_frontend"), dict(backend="other"), dict(clone_schema=None)]:
            self.create("unrelated", START, **override)
        rows = self.run_chart("D1", "save_fields")
        self.assertEqual(len(rows), 2)
        file, mic = sorted(rows, key=lambda r: -r["creations"])
        keys = ["creations", "quality_reported", "quality_unknown", "retries_reported",
                "rerecords_reported", "first_decisions", "first_accepted",
                "explicit_preferences", "inconsistent"]
        self.assertEqual([file[k] for k in keys], [3, 1, 1, 1, 0, 0, 0, 0, 1])
        self.assertEqual([mic[k] for k in keys], [2, 1, 0, 1, 1, 2, 1, 1, 0])

    def test_protocol_and_install_intersection_do_not_infer_sources(self):
        self.create("host", START, channel="stable", os="macos")
        self.create("both", START, channel="stable", os="macos")
        self.create("legacy", START, clone_schema=None)
        self.add("frontend", START, "voice_reference_ready", source_kind="file")
        self.add("both", START, "voice_reference_ready", source_kind="mic")
        self.add("unknown", START, "voice_reference_ready", source=None)
        self.add("host", START, "voice_reference_ready", analytics_schema=1)
        self.add("frontend", START, "voice_created", kind="official", clone_schema=None)
        row = self.run_chart("D1", "paired")[0]
        self.assertEqual([row[k] for k in ("installs", "both_sources", "host_only",
                          "frontend_only", "unknown_source")], [4, 1, 1, 1, 1])
        versions = self.run_chart("D1", "versions")
        self.assertEqual(sum(r["total"] for r in versions), 3)
        self.assertEqual(sum(r["covered"] for r in versions), 2)

    def test_core_rates(self):
        method = "voice_creation_method_selected"
        for install in ("direct", "preview", "late", "design"):
            self.add(install, START, method, method="design")
        for install in ("direct", "preview", "late"):
            self.add(install, START + 1, method, method="clone")
            self.add(install, START + 2, method, method="clone")
            self.add(install, START + 3, "voice_clone_preview_played")
        self.create("direct", START + 4)
        self.create("preview", START + 5, save_path="previewed")
        self.create("late", START + 4, save_path="previewed", source="web_frontend")
        self.create("late", START + 3 + DAY, save_path="previewed")
        self.add("fresh", NOW - 10, method, method="clone")
        for key, n, total in [("L1", 3, 4), ("L2", 2, 3), ("L3", 1, 3)]:
            rows = self.run_chart(key, "rate")
            self.assertEqual(sum(r["pending"] for r in rows), int(key != "L3"))
            self.assertEqual((rows[0]["converted_installs"], rows[0]["mature"]), (n, total))
            self.assertAlmostEqual(rows[0]["converted_rate"], n / total)

    def test_core_listening(self):
        for install in ("early", "expired", "wrong_scope"):
            self.create(install, START)
        self.create("new", NOW - 300)
        for install, offset, scope in [("early", 301, "any"), ("early", 302, "any"),
                                       ("expired", WINDOW, "any"), ("wrong_scope", 303, "first")]:
            self.add(install, START + offset, "voice_clone_listening_milestone", scope=scope)
        mature, pending = self.run_chart("L4", "rate")
        self.assertEqual((mature["mature"], mature["converted_installs"]), (3, 1))
        self.assertAlmostEqual(mature["converted_rate"], 1 / 3)
        self.assertIsNone(pending["converted_rate"])

    def test_partial_sessions_and_direct_path(self):
        for key, series in QUERIES:
            with self.subTest(chart=key, series=series):
                self.assertEqual(self.run_chart(key, series), [])
        self.add("a", START, "voice_clone_source_selected", source_kind="file")
        self.add("a", START + 1, "voice_reference_import_result", outcome="failed")
        self.add("a", START + 2, "voice_reference_import_result", outcome="success")
        self.add("a", START + 3, "voice_reference_ready", source_kind="file")
        self.add("a", START + 4, "voice_created", kind="clone", save_path="direct")
        self.assertEqual(self.run_chart("F3", "file")[0]["confirmed_installs"], 1)
        self.assertEqual(self.run_chart("F4", "direct")[0]["saved_installs"], 1)
        self.assertEqual(self.run_chart("F4", "preview")[0]["saved_installs"], 0)
        self.add("b", START, "setup_voice_options_viewed", first_run=True)
        self.add("b", START + 30, "listening_started", clone_schema=None)
        self.add("b", START + 86400, "project_imported", clone_schema=None)
        protected = self.run_chart("A2", "listening")[0]
        self.assertEqual((protected["started_installs"], protected["imported_installs"]), (1, 0))


if __name__ == "__main__":
    unittest.main()
