"""Python-owned observations, filtering, selection and transactional QC workspace.

Numeric views: float64 values, int64 UTC nanoseconds (intervals at their end).
Exact rows: UTF-8 JSON byte arena + uint64 offsets, preserving arbitrary JSON
IDs/results/quality, absent vs null, original timestamp spelling and row order.
One concatenation at finalization; no growing DataFrame. Invalid timestamps
remain in the table but are excluded from the temporal index.
"""

import gc
import json
from array import array
from collections import Counter

import numpy as np
import pandas as pd


def field_texts(text):
    """JSON object fields as original tokens, including huge/exact decimals."""
    decoder = json.JSONDecoder()
    position = 0
    while text[position].isspace():
        position += 1
    if text[position] != "{":
        raise ValueError("Expected JSON object")
    position += 1
    fields = {}
    while True:
        while text[position].isspace():
            position += 1
        if text[position] == "}":
            return fields
        key, position = decoder.raw_decode(text, position)
        while text[position].isspace():
            position += 1
        if text[position] != ":":
            raise ValueError("Expected field separator")
        position += 1
        while text[position].isspace():
            position += 1
        start = position
        _, position = decoder.raw_decode(text, position)
        fields[key] = text[start:position]
        while text[position].isspace():
            position += 1
        if text[position] == ",":
            position += 1
        elif text[position] != "}":
            raise ValueError("Expected object separator")


def row_texts(text):
    decoder = json.JSONDecoder()
    position = 1
    while True:
        while text[position].isspace():
            position += 1
        if text[position] == "]":
            return
        start = position
        _, position = decoder.raw_decode(text, position)
        yield text[start:position]
        while text[position].isspace():
            position += 1
        if text[position] == ",":
            position += 1


class Workspace:
    def __init__(self):
        self.raw = bytearray()
        self.offsets = array("Q", [0])
        self.chunks = []
        self.qualities = Counter()
        self.qualityCodes = {}
        self.qualityClasses = {0: "none"}
        self.qualityInfo = {}
        self.qualityTokens = {0: "null"}
        self.options = {}
        self.active_filter = "all"
        self.selection_anchor = None
        self.job = None
        self.missing_values = set()
        self.count = 0
        self.window_count = 0
        self.ready = False
        self.revision = 0
        self.selection_revision = 0
        self.correction = None
        self.navigation = None
        self.focus = None
        self.table_context = None
        self.context_enabled = False
        self.value_tokens = {}
        self.provenance = []
        self.commit_projection = None
        self.commit_preparation = None
        self.upload = None
        self.baseline_revision = 0
        self.baseline_values = {}
        self.references = {}
        self.reference_loading = None
        self.reference_revision = 0

    def configure(self, options):
        from provenance import combined_limit

        combined_limit(options)
        self.options = options
        self.missing_values = set(options.get("missingValues", []))
        self.classify_quality(options.get("classifications", []))
        return True

    def append(self, page_text, scope="window", limit=None):
        if self.ready:
            raise ValueError("Workspace already finalized")

        def invalid_constant(value):
            raise ValueError("Non-standard JSON constant: " + value)

        page = json.loads(page_text, parse_constant=invalid_constant)
        rows = page.get("value")
        if not isinstance(rows, list) or len(rows) > 5000:
            raise ValueError(
                "Invalid page or source ignored bounded page size"
            )
        if scope not in ("window", "history"):
            raise ValueError("Invalid observation scope")
        if limit is not None:
            if type(limit) is not int or not 0 <= limit <= 20000:
                raise ValueError("Invalid history limit")
            rows = rows[:limit]
        values, times, quality = [], [], []
        new_quality = []
        exact_rows = row_texts(field_texts(page_text)["value"])
        for row, exact_text in zip(rows, exact_rows):
            if not isinstance(row, dict):
                raise ValueError("Invalid observation")
            encoded = exact_text.encode("utf-8")
            self.raw.extend(encoded)
            self.offsets.append(len(self.raw))
            value = row.get("result")
            try:
                number = (
                    float(value)
                    if isinstance(value, (int, float, str))
                    and not isinstance(value, bool)
                    else np.nan
                )
            except (OverflowError, ValueError):
                number = np.nan
            values.append(
                number
                if np.isfinite(number) and number not in self.missing_values
                else np.nan
            )
            raw_time = row.get("phenomenonTime")
            parts = (
                raw_time.strip().split("/")
                if isinstance(raw_time, str)
                else []
            )
            try:
                parsed = [pd.Timestamp(part.strip()) for part in parts]
                parsed = [
                    (
                        t.tz_localize("UTC")
                        if t.tzinfo is None
                        else t.tz_convert("UTC")
                    )
                    for t in parsed
                ]
                stamp = (
                    parsed[-1].value
                    if 1 <= len(parsed) <= 2 and parsed[0] <= parsed[-1]
                    else pd.NaT.value
                )
            except (ValueError, OverflowError, IndexError):
                stamp = pd.NaT.value
            times.append(stamp)
            key = field_texts(exact_text).get("resultQuality", "<absent>")
            self.qualities[key] += 1
            if "resultQuality" in row and row["resultQuality"] is not None:
                if key not in self.qualityCodes:
                    self.qualityCodes[key] = len(self.qualityCodes) + 1
                    self.qualityTokens[self.qualityCodes[key]] = key
                    new_quality.append([self.qualityCodes[key], key])
                quality.append(self.qualityCodes[key])
            else:
                quality.append(0)
        self.count += len(rows)
        self.window_count += len(rows) if scope == "window" else 0
        self.chunks.append(
            (
                np.array(times, dtype="int64"),
                np.array(values, dtype="float64"),
                np.array(quality, dtype="uint32"),
                np.full(len(rows), scope == "window", dtype="bool"),
            )
        )
        next_link = page.get("@iot.nextLink")
        if next_link is not None and not isinstance(next_link, str):
            raise ValueError("Invalid nextLink")
        return {
            "count": self.window_count,
            "appended": len(rows),
            "next": next_link,
            "qualityValues": new_quality,
        }

    def classify_quality(self, classifications, staged=False):
        if staged == "reference":
            if self.reference_loading is None:
                raise ValueError("No reference is loading")
            return self.reference_loading.classify_quality(classifications)
        # Interpretations come exclusively from the original TypeScript helpers.
        for item in classifications:
            code, label = int(item[0]), str(item[1])
            info = item[2] if len(item) > 2 else {}
            if staged:
                target = (
                    self.correction if staged == "correction" else self.job
                )
                target.classifications[code] = (label, info)
            else:
                self.qualityClasses[code] = label
                self.qualityInfo[code] = info
                self._predicate_cache = None
        return True

    def _finalize_arrays(self):
        if self.ready:
            raise ValueError("Workspace already finalized")
        self.offsets = np.frombuffer(self.offsets, dtype="uint64")
        self.times, self.values, self.quality, self.window = [
            (
                np.concatenate([chunk[i] for chunk in self.chunks])
                if self.chunks
                else np.array([], dtype=dtype)
            )
            for i, dtype in enumerate(("int64", "float64", "uint32", "bool"))
        ]
        self.chunks.clear()
        # Stable order supports duplicate and out-of-order instants without changing exact rows.
        valid = np.flatnonzero(self.times != pd.NaT.value)
        self.order = valid[np.argsort(self.times[valid], kind="stable")]
        self.index = self.times[self.order]
        invalid = np.flatnonzero(self.times == pd.NaT.value)
        self.table_order = (
            np.concatenate((self.order, invalid))
            if len(invalid)
            else self.order
        )
        self.table_order = self.table_order[self.window[self.table_order]]
        deltas = np.diff(self.index)
        positive = deltas[deltas > 0]
        self.cadence = int(np.median(positive)) if len(positive) else 0

    def finalize(self):
        self._finalize_arrays()
        self.original_values = self.values.copy()
        self.baseline_quality = self.quality.copy()
        self.persisted_heads = np.full(self.count, -1, dtype="int32")
        self.baseline_version_codes = np.zeros(self.count, dtype="uint32")
        self.baseline_version_tokens = {1: None}
        self.baseline_version_lookup = {None: 1}
        self.value_modified = np.zeros(self.count, dtype="bool")
        self.operation_heads = np.full(self.count, -1, dtype="int32")
        self.selected = np.zeros(self.count, dtype="bool")
        self.current_quality = self.quality.copy()
        self.quality_pending = np.zeros(self.count, dtype="bool")
        self.has_draft = np.zeros(self.count, dtype="bool")
        self.stale = np.zeros(self.count, dtype="uint8")
        self.pending = self.initial_pending()
        checks = len(self.options.get("constraints") or [])
        self.outcome_states = np.zeros((checks + 1, self.count), dtype="uint8")
        self.reason_codes = np.zeros((checks + 1, self.count), dtype="uint32")
        self.reason_texts = [""]
        self._predicate_cache = None
        self.ready = True
        return self.metadata()

    def initial_pending(self):
        pending = np.zeros(self.count, dtype="uint8")
        for code in np.unique(self.quality):
            mask = self.qualityInfo.get(int(code), {}).get("mask")
            bits = sum(
                1 << slot
                for slot in range(
                    1, len(self.options.get("constraints") or []) + 1
                )
                if mask is None
                or ((int(mask) >> (2 * slot)) & 3) not in (2, 3)
            )
            pending[self.quality == code] = bits
        return pending

    def revalidation_summary(self):
        counts = {
            str(slot): int(
                np.count_nonzero(
                    self.window & ((self.pending & (1 << slot)) != 0)
                )
            )
            for slot in range(
                1, len(self.options.get("constraints") or []) + 1
            )
        }
        return {
            "observations": int(
                np.count_nonzero(self.window & (self.pending != 0))
            ),
            "checks": sum(counts.values()),
            "bySlot": counts,
        }

    def metadata(self):
        if not self.ready:
            return {"count": self.count, "ready": False}
        visible_times = self.times[self.order[self.window[self.order]]]
        return {
            "count": int(np.count_nonzero(self.window)),
            "ready": True,
            "state": self.state(),
            "extent": (
                [float(visible_times[0] / 1e6), float(visible_times[-1] / 1e6)]
                if len(visible_times)
                else None
            ),
            "invalidTimestamps": int(self.count - len(self.index)),
            "nonNumericalOrMissing": int(
                np.count_nonzero(~np.isfinite(self.values))
            ),
            "cadenceMs": self.cadence / 1e6,
            "storageBytes": len(self.raw)
            + sum(
                a.nbytes
                for a in (
                    self.offsets,
                    self.times,
                    self.values,
                    self.quality,
                    self.order,
                    self.index,
                )
            ),
            "qualitySummary": dict(self.qualities.most_common(100)),
            "distinctQualityValues": len(self.qualities),
            "qualitySummaryTruncated": len(self.qualities) > 100,
        }

    def exact_row(self, index):
        raw = self.raw[
            int(self.offsets[index]) : int(self.offsets[index + 1])
        ].decode("utf-8")
        return field_texts(raw)

    def _predicates(self):
        if self._predicate_cache is None:
            maximum = len(self.qualityCodes) + 1
            predicates = {}
            for name in (
                "pending",
                "pendingMissing",
                "failed",
                "passed",
                "accepted",
                "rejected",
                "not_reviewed",
            ):
                lookup = np.array(
                    [
                        bool(self.qualityInfo.get(code, {}).get(name, False))
                        for code in range(maximum)
                    ],
                    dtype="bool",
                )
                predicates[name] = lookup[self.current_quality]
            predicates["passed"] &= (
                (self.pending == 0) & (self.stale == 0) & ~self.quality_pending
            )
            predicates["pending"] = (
                np.where(
                    np.isfinite(self.values),
                    predicates["pending"],
                    predicates.pop("pendingMissing"),
                )
                | (self.pending != 0)
                | (self.stale != 0)
                | self.quality_pending
            )
            # Unknown/repaired stale pairs are cleared by the validated engine.
            self._predicate_cache = {
                key: value & self.window for key, value in predicates.items()
            }
        return {
            **self._predicate_cache,
            "all": self.window,
            "changed": (
                (self.current_quality != self.quality)
                | (self.stale != 0)
                | self.value_modified
                | self.quality_pending
            )
            & self.window,
            "selected": self.selected & self.window,
        }

    def visible_order(self):
        visible = self.table_order[
            self._predicates()[self.active_filter][self.table_order]
        ]
        if self.table_context is not None and self.context_enabled:
            start, end = self.table_context
            lower, upper = int(start * 1e6), int(end * 1e6)
            # A selection outside the chart viewport still needs a table page.
            if (
                self.selection_anchor is None
                or lower <= self.times[self.selection_anchor] <= upper
            ):
                visible = visible[
                    (self.times[visible] >= lower)
                    & (self.times[visible] <= upper)
                ]
        if self.selection_anchor is not None:
            return visible
        selected = self.selected[visible]
        return np.concatenate((visible[selected], visible[~selected]))

    def navigation_status(self):
        if self.navigation is None:
            return None
        result = {
            key: self.navigation.get(key)
            for key in (
                "mode",
                "category",
                "total",
                "position",
                "range",
                "focus",
            )
        }
        if result["mode"] == "issues":
            ids = self.order[
                self._predicates()[result["category"]][self.order]
            ]
            result["total"] = len(ids)
            own = (
                np.flatnonzero(ids == self.focus)
                if self.focus is not None
                else np.array([], dtype=int)
            )
            result["position"] = int(own[0]) + 1 if len(own) else 0
        result["observation"] = (
            self.exact_row(self.focus) if self.focus is not None else None
        )
        return result

    def state(self):
        predicates = self._predicates()
        return {
            "activeFilter": self.active_filter,
            "counts": {
                key: int(np.count_nonzero(value))
                for key, value in predicates.items()
            },
            "filteredCount": len(self.visible_order()),
            "selection": self.selection_summary(),
            "qualityCounts": self.quality_counts(
                self.table_order, self.current_quality, working=True
            ),
            "revalidation": self.revalidation_summary(),
            "modifiedCount": int(np.count_nonzero(self.value_modified)),
            "revision": self.revision,
            "operations": len(self.provenance),
            "navigation": self.navigation_status(),
        }

    def scope_indices(self, start=None, end=None):
        if start is None and end is None:
            return self.table_order
        lo = (
            0
            if start is None
            else int(
                np.searchsorted(self.index, int(start * 1e6), side="left")
            )
        )
        hi = (
            len(self.index)
            if end is None
            else int(np.searchsorted(self.index, int(end * 1e6), side="right"))
        )
        ids = self.order[lo:hi]
        return ids[self.window[ids]]

    def overview(self, start=None, end=None):
        if not self.ready:
            raise ValueError("Workspace not finalized")
        ids = self.scope_indices(start, end)
        return {
            "total": len(ids),
            "counts": self.quality_counts(
                ids, self.current_quality, working=True, automatic=True
            ),
            "changed": int(
                np.count_nonzero(self._predicates()["changed"][ids])
            ),
            "reviewCounts": self.review_counts(ids),
        }

    def filter(self, name, select_matches=True):
        predicates = self._predicates()
        if name not in predicates:
            raise ValueError("Unknown observation filter")
        matching = predicates[name].copy()
        self.active_filter = name
        self.selection_anchor = None
        if select_matches:
            if not np.array_equal(matching, self.selected):
                self.selection_revision += 1
            self.selected[:] = matching
        # The chart zooms to what a filter lists; 'all' zooms back out to the whole period.
        zoom = None
        times = self.times[matching & (self.times != pd.NaT.value)]
        if len(times):
            bounds = self.times[self.window & (self.times != pd.NaT.value)]
            lo, hi = times.min() / 1e6, times.max() / 1e6
            pad = 0 if name == "all" else max((hi - lo) * 0.05, 300000)
            zoom = [
                max(float(bounds.min() / 1e6), lo - pad),
                min(float(bounds.max() / 1e6), hi + pad),
            ]
        return {
            **self.selection_summary(),
            "state": self.state(),
            "range": zoom,
        }

    def draft_rows(self, indices):
        result = {}
        for i in indices:
            if not self.has_draft[i]:
                continue
            outcomes = [
                {
                    "slot": slot,
                    "state": int(self.outcome_states[slot, i]),
                    "reason": self.reason_texts[self.reason_codes[slot, i]],
                }
                for slot in range(len(self.reason_codes))
                if self.reason_codes[slot, i]
            ]
            result[str(i)] = {
                "qualityPending": bool(self.quality_pending[i]),
                "resultToken": self.value_tokens.get(
                    int(i), self.exact_row(int(i)).get("result", "null")
                ),
                "resultQualityToken": self.qualityTokens[
                    int(self.current_quality[i])
                ],
                "staleSlots": [
                    slot
                    for slot in range(1, len(self.reason_codes))
                    if self.stale[i] & (1 << slot)
                ],
                "outcomes": outcomes,
            }
        return result

    def page(self, offset=0, limit=100, focus=False):
        if (
            not self.ready
            or not isinstance(offset, int)
            or offset < 0
            or not isinstance(limit, int)
            or not 1 <= limit <= 200
        ):
            raise ValueError("Invalid exact page request")
        visible = self.visible_order()
        target = (
            self.selection_anchor
            if self.selection_anchor is not None
            else self.focus
        )
        if focus and target is not None:
            position = np.flatnonzero(visible == target)
            if len(position):
                offset = int(position[0]) // limit * limit
        indices = visible[offset : offset + limit].tolist()
        return {
            "offset": offset,
            "total": len(visible),
            "indices": indices,
            "drafts": self.draft_rows(indices),
            "rows": [self.exact_row(i) for i in indices],
            "selected": [str(i) for i in indices if self.selected[i]],
        }

    def select(
        self,
        keys=None,
        start=None,
        end=None,
        add=None,
        remove=None,
        all=False,
        filtered=False,
        category=None,
        focus=False,
        interval_mode="replace",
        range_anchor=None,
        toggle=None,
    ):
        if not self.ready:
            raise ValueError("Workspace not finalized")

        def indices(values):
            if len(values) > 5000:
                raise ValueError("Selection request exceeds bounded view")
            result = np.array([int(key) for key in values], dtype="int64")
            if np.any(result < 0) or np.any(result >= self.count):
                raise ValueError("Invalid selection key")
            if np.any(~self.window[result]):
                raise ValueError("History observations cannot be selected")
            return result

        if interval_mode not in ("replace", "add", "remove"):
            raise ValueError("Unknown interval selection mode")
        chosen = self.selected.copy()
        if category is not None:
            if category not in (
                "review_accepted",
                "review_rejected",
                "review_not_reviewed",
                "changed",
                "pass",
                "failed",
                "partial",
                "missing",
                "none",
                "unknown",
                "stale",
                "accepted",
                "rejected",
                "all",
                "failed_partial",
                "no_data",
                "modified",
                "pending",
            ):
                raise ValueError("Unknown quality category")
            ids = self.scope_indices(start, end)
            matching = np.zeros(len(ids), dtype="bool")
            if category.startswith("review_"):
                matching = self._predicates()[
                    category.removeprefix("review_")
                ][ids]
            elif category in ("accepted", "rejected"):
                matching = self._predicates()[category][ids]
            elif category in ("all", "changed", "pending"):
                matching = self._predicates()[category][ids]
            elif category == "modified":
                matching = self.value_modified[ids]
            else:
                labels = (
                    ("failed", "partial")
                    if category == "failed_partial"
                    else ("missing",) if category == "no_data" else (category,)
                )
                for stale_value in (False, True):
                    codes = [
                        code
                        for code in self.qualityTokens
                        if (
                            (
                                self.qualityInfo.get(code, {}).get(
                                    "automaticStaleLabel"
                                )
                                or self.qualityInfo.get(code, {}).get(
                                    "staleLabel"
                                )
                                if stale_value
                                else None
                            )
                            or self.qualityInfo.get(code, {}).get(
                                "automaticLabel"
                            )
                            or self.qualityClasses.get(code, "unknown")
                        )
                        in labels
                    ]
                    matching |= np.isin(self.current_quality[ids], codes) & (
                        (self.stale[ids] != 0) == stale_value
                    )
                if category == "no_data":
                    matching |= ~np.isfinite(self.values[ids])
            chosen[:] = False
            chosen[ids[matching]] = True
        elif all or filtered:
            chosen[:] = (
                self._predicates()[self.active_filter]
                if filtered
                else self.window
            )
        elif start is not None and end is not None:
            if interval_mode == "replace":
                chosen[:] = False
            chosen[self.scope_indices(start, end)] = interval_mode != "remove"
        elif range_anchor is not None:
            target, anchor = indices(
                [range_anchor["target"], range_anchor["anchor"]]
            )
            if (
                self.times[target] != pd.NaT.value
                and self.times[anchor] != pd.NaT.value
            ):
                lower, upper = sorted((self.times[target], self.times[anchor]))
                lo = np.searchsorted(self.index, lower, side="left")
                hi = np.searchsorted(self.index, upper, side="right")
                ids = self.order[lo:hi]
                chosen[ids] |= self.window[ids]
            else:
                chosen[target] = True
        elif keys is not None:
            chosen[:] = False
            chosen[indices(keys)] = True
        else:
            chosen[indices(add or [])] = True
            chosen[indices(remove or [])] = False
            toggled = indices(toggle or [])
            chosen[toggled] = ~chosen[toggled]
        if not np.array_equal(chosen, self.selected):
            self.selection_revision += 1
        self.selected = chosen
        self.selection_anchor = None
        if focus:
            selected = self.table_order[chosen[self.table_order]]
            if len(selected):
                self.selection_anchor = int(selected[0])
                if not self._predicates()[self.active_filter][
                    self.selection_anchor
                ]:
                    self.active_filter = "all"
        return {
            **self.selection_summary(),
            "state": self.state(),
            "focus": (
                str(self.selection_anchor)
                if self.selection_anchor is not None
                else None
            ),
        }

    def selection_summary(self):
        visible = self.visible_order()
        positions = np.flatnonzero(self.selected[visible])
        valid_times = self.times[
            self.selected & self.window & (self.times != pd.NaT.value)
        ]
        bounds = (
            (int(valid_times.min()), int(valid_times.max()))
            if len(valid_times)
            else None
        )
        return {
            "count": int(np.count_nonzero(self.selected)),
            "extent": [value / 1e6 for value in bounds] if bounds else None,
            "interval": (
                [pd.Timestamp(value, tz="UTC").isoformat() for value in bounds]
                if bounds
                else None
            ),
            "revision": self.selection_revision,
            "offset": int(positions[0]) if len(positions) else 0,
            "key": str(visible[positions[0]]) if len(positions) else None,
        }

    def review_counts(self, indices):
        counts = Counter()
        codes, sizes = np.unique(
            self.current_quality[indices], return_counts=True
        )
        for code, size in zip(codes.tolist(), sizes.tolist()):
            info = self.qualityInfo.get(code, {})
            label = info.get("review", "unknown")
            counts[label] += size
        return dict(counts)

    def quality_counts(self, indices, codes, working=False, automatic=False):
        classes = Counter()
        for stale_value in (False, True) if working else (False,):
            subset = (
                indices[(self.stale[indices] != 0) == stale_value]
                if working
                else indices
            )
            unique, counts = np.unique(codes[subset], return_counts=True)
            for code, count in zip(unique.tolist(), counts.tolist()):
                info = self.qualityInfo.get(code, {})
                label = (
                    info.get(
                        "automaticStaleLabel" if automatic else "staleLabel"
                    )
                    if stale_value
                    else None
                )
                classes[
                    label
                    or (info.get("automaticLabel") if automatic else None)
                    or self.qualityClasses.get(code, "unknown")
                ] += count
        return dict(classes)

    def series(self, start=None, end=None, budget=4000):
        result = self._primary_series(start, end, budget)
        result["references"] = [
            reference.plot(start, end, budget)
            for reference in self.references.values()
        ]
        return result

    def _primary_series(self, start=None, end=None, budget=4000):
        if not self.ready:
            raise ValueError("Workspace not finalized")
        budget = max(100, min(int(budget), 4000))
        lo = (
            0
            if start is None
            else int(
                np.searchsorted(self.index, int(start * 1e6), side="left")
            )
        )
        hi = (
            len(self.index)
            if end is None
            else int(np.searchsorted(self.index, int(end * 1e6), side="right"))
        )
        ids = self.order[lo:hi]
        ids = ids[self.window[ids]]
        original_buckets = []
        points, observations, quality_buckets, review_buckets = [], [], [], []
        if self.context_enabled:
            self.table_context = (
                (start, end) if start is not None and end is not None else None
            )
        if not len(ids):
            return {
                "points": points,
                "exact": True,
                "visibleCount": 0,
                "observations": [],
                "qualityBuckets": [],
                "originalQualityBuckets": [],
                "reviewBuckets": [],
                "drafts": {},
            }
        times = self.times[ids]
        drift_runs = None
        if (
            self.correction is not None
            and self.correction.operation == "drift"
        ):
            # Keep sampled proposal points from different runs disconnected.
            drift_runs = np.zeros(self.count, dtype="int32")
            drift_runs[ids] = np.cumsum(
                ~self.correction.touched[ids], dtype="int32"
            )
        # M4 per temporal bucket. Reserve one separator per bucket for conservative gaps.
        exact = len(ids) * 2 <= budget
        # Keep selected markers visible even when M4 would omit their samples.
        highlighted = self.selected[ids] | (ids == self.focus)
        selected_ids = ids[highlighted]
        reserve = min(budget // 4, len(selected_ids))
        bucket_count = max(
            1,
            (budget - reserve)
            // (14 if self.value_tokens or self.correction is not None else 6),
        )
        if exact:
            groups = [np.array([i]) for i in ids]
        else:
            span = max(1, int(times[-1]) - int(times[0]) + 1)
            bucket = np.minimum(
                (
                    (times - times[0]).astype("float64") / span * bucket_count
                ).astype("int64"),
                bucket_count - 1,
            )
            groups = np.split(ids, np.flatnonzero(np.diff(bucket)) + 1)
        previous = None
        for group in groups:
            ts = self.times[group]
            ys = self.values[group]
            finite = np.flatnonzero(np.isfinite(ys))
            gaps = (
                np.flatnonzero(np.diff(ts) > self.cadence * 1.5)
                if self.cadence
                else np.array([], dtype=int)
            )
            if (
                previous is not None
                and self.cadence
                and int(ts[0]) - previous > self.cadence * 1.5
            ):
                points.append([(previous + int(ts[0])) / 2e6, None])
            if exact:
                selected = [0]
            elif len(finite):
                selected = sorted(
                    set(
                        [
                            0,
                            len(group) - 1,
                            int(finite[np.argmin(ys[finite])]),
                            int(finite[np.argmax(ys[finite])]),
                        ]
                    )
                )
            else:
                selected = [0]
            if not exact:
                for source in [
                    self.original_values,
                    *(
                        [self.correction.values]
                        if self.correction is not None
                        else []
                    ),
                ]:
                    source_values = source[group]
                    finite_source = np.flatnonzero(np.isfinite(source_values))
                    if len(finite_source):
                        selected = sorted(
                            set(
                                selected
                                + [
                                    int(
                                        finite_source[
                                            np.argmin(
                                                source_values[finite_source]
                                            )
                                        ]
                                    ),
                                    int(
                                        finite_source[
                                            np.argmax(
                                                source_values[finite_source]
                                            )
                                        ]
                                    ),
                                ]
                            )
                        )
                    source_missing = np.flatnonzero(
                        ~np.isfinite(source_values)
                    )
                    if len(source_missing):
                        selected = sorted(
                            set(selected + [int(source_missing[0])])
                        )
                if drift_runs is not None:
                    affected = np.flatnonzero(self.correction.touched[group])
                    if len(affected):
                        selected = sorted(
                            set(
                                selected
                                + [int(affected[0]), int(affected[-1])]
                            )
                        )
            # Keep an explicit missing sample and an inferred gap within a bucket.
            missing = np.flatnonzero(~np.isfinite(ys))
            if not exact and len(missing):
                selected = sorted(set(selected + [int(missing[0])]))
            entries = [
                [
                    float(ts[i] / 1e6),
                    float(ys[i]) if np.isfinite(ys[i]) else None,
                    int(group[i]),
                ]
                for i in selected
            ]
            if len(gaps):
                i = int(gaps[0])
                entries.append([(int(ts[i]) + int(ts[i + 1])) / 2e6, None])
                entries.sort(key=lambda p: p[0])
            points.extend(entries)
            observations.extend(
                [
                    [
                        int(group[i]),
                        self.exact_row(int(group[i])),
                        bool(self.selected[group[i]]),
                    ]
                    for i in selected
                ]
            )
            half = max(self.cadence / 2e6, 0.5)
            for codes, buckets, working in (
                (self.quality, original_buckets, False),
                (self.current_quality, quality_buckets, True),
            ):
                buckets.append(
                    [
                        float(ts[0] / 1e6) - half,
                        float(ts[-1] / 1e6) + half,
                        self.quality_counts(
                            group, codes, working, automatic=True
                        ),
                    ]
                )
            review_buckets.append(
                [
                    float(ts[0] / 1e6) - half,
                    float(ts[-1] / 1e6) + half,
                    self.review_counts(group),
                ]
            )
            previous = int(ts[-1])
        if not exact and reserve:
            samples = selected_ids[
                np.linspace(0, len(selected_ids) - 1, reserve, dtype=int)
            ]
            if self.focus is not None and np.any(ids == self.focus):
                samples = np.unique(np.append(samples, self.focus))
            present = {row[0] for row in observations}
            for i in samples:
                if int(i) in present:
                    continue
                points.append(
                    [
                        float(self.times[i] / 1e6),
                        (
                            float(self.values[i])
                            if np.isfinite(self.values[i])
                            else None
                        ),
                        int(i),
                    ]
                )
                observations.append([int(i), self.exact_row(int(i)), True])
            points.sort(key=lambda point: point[0])
        return {
            "points": points,
            "exact": exact,
            "visibleCount": len(ids),
            "observations": observations,
            "qualityBuckets": quality_buckets,
            "originalQualityBuckets": original_buckets,
            "reviewBuckets": review_buckets,
            "drafts": self.draft_rows([row[0] for row in observations]),
            **(
                {
                    "previewRuns": {
                        str(row[0]): int(drift_runs[row[0]])
                        for row in observations
                        if self.correction.touched[row[0]]
                    }
                }
                if drift_runs is not None
                else {}
            ),
            "previewTokens": {
                str(row[0]): self.correction.tokens.get(
                    row[0], self.exact_row(row[0]).get("result", "null")
                )
                for row in observations
                if self.correction is not None
                and self.correction.touched[row[0]]
            },
            "preview": {
                str(row[0]): (
                    float(self.correction.values[row[0]])
                    if np.isfinite(self.correction.values[row[0]])
                    else None
                )
                for row in observations
                if self.correction is not None
                and self.correction.touched[row[0]]
            },
        }

    def begin_reference(self, slot, descriptor):
        self.ensure_editable()
        from references import Reference, compatible

        if (
            not self.ready
            or self.job is not None
            or self.reference_loading is not None
        ):
            raise ValueError("Wait for the current workspace operation")
        if slot not in ("ref1", "ref2") or slot in self.references:
            raise ValueError(
                "Choose an empty reference slot (maximum two references)"
            )
        primary = self.options.get("primary") or {}
        compatible(primary, descriptor)
        identity = (descriptor.get("sourceId"), descriptor.get("id"))
        if identity == (primary.get("sourceId"), primary.get("id")) or any(
            identity == (r.descriptor.get("sourceId"), r.descriptor.get("id"))
            for r in self.references.values()
        ):
            raise ValueError("Choose a distinct reference Datastream")
        ref = Reference(slot, descriptor)
        ref.configure(
            {
                "missingValues": list(self.missing_values),
                "classifications": descriptor.get("classifications", []),
            }
        )
        self.reference_loading = ref
        interval = self.options.get("temporalExtent")
        if not interval:
            ids = self.order[self.window[self.order]]
            if not len(ids):
                self.abort_reference()
                raise ValueError(
                    "The primary workspace has no temporal extent"
                )
            interval = [
                pd.Timestamp(self.times[i], tz="UTC").isoformat()
                for i in (ids[0], ids[-1])
            ]
        return {"start": interval[0], "end": interval[1]}

    def reference_append(self, page_text):
        if self.reference_loading is None:
            raise ValueError("No reference is loading")
        return self.reference_loading.append(page_text)

    def finish_reference(self):
        if self.reference_loading is None:
            raise ValueError("No reference is loading")
        ref = self.reference_loading
        ref.finalize()
        self.references[ref.slot] = ref
        self.reference_loading = None
        self.reference_revision += 1
        self.correction = None
        return self.reference_list()

    def reference_list(self):
        return [ref.summary() for ref in self.references.values()]

    def abort_reference(self):
        if self.reference_loading is not None:
            self.reference_loading.dispose()
        self.reference_loading = None
        gc.collect()
        return True

    def remove_reference(self, slot):
        self.ensure_editable()
        if self.job is not None or self.reference_loading is not None:
            raise ValueError("Wait for the current workspace operation")
        if slot not in self.references:
            raise ValueError("Reference is not loaded")
        self.references.pop(slot).dispose()
        self.reference_revision += 1
        self.correction = None
        gc.collect()
        return self.reference_list()

    def navigate(self, **kwargs):
        from navigation import navigate

        return navigate(self, **kwargs)

    def focus_observation(self, key, duration=604800000):
        i = int(key)
        if (
            i < 0
            or i >= self.count
            or not self.window[i]
            or self.times[i] == pd.NaT.value
        ):
            raise ValueError("Choose an observation with a valid timestamp")
        result = self.navigate(
            mode="browse",
            action="date",
            at=float(self.times[i] / 1e6) - duration / 2,
            duration=duration,
        )
        self.focus = i
        result["focus"], result["observation"] = str(i), self.exact_row(i)
        positions = np.flatnonzero(self.visible_order() == i)
        result["offset"] = int(positions[0]) if len(positions) else 0
        return result

    def inspection_context(self, enabled=False):
        self.context_enabled = bool(enabled)
        return {"state": self.state()}

    def ensure_editable(self):
        if self.upload is not None:
            raise ValueError("Finish the frozen upload session before editing")

    def correction_preview(
        self, operation, parameters=None, commit_message=None
    ):
        self.ensure_editable()
        from corrections import Preview
        from review import Review

        prepared = (
            Review(self, parameters or {}, commit_message)
            if operation == "human_review"
            else Preview(self, operation, parameters or {}, commit_message)
        )
        self.correction = prepared
        return prepared.summary

    def drift_definition(self, parameters):
        from corrections import drift_definition

        return drift_definition(self, parameters)

    def operation_message(
        self, operation, parameters=None, slots=None, scope=None
    ):
        from provenance import default_message, message, qc_parameters

        params = (
            qc_parameters(self, slots, scope)
            if operation == "qc"
            else parameters or {}
        )
        return {"message": message(default_message(operation, params))}

    def upload_command(self, action, **kwargs):
        from persistence import Upload

        if action == "begin":
            if self.upload is not None:
                raise ValueError("An upload session is already open")
            self.upload = Upload(self, **kwargs)
            return self.upload.status()
        if self.upload is None:
            raise ValueError("No upload session is open")
        if action == "finish":
            result = self.upload.finish()
            self.upload = None
            return result
        if action not in (
            "configure",
            "validate_step",
            "next",
            "read_page",
            "sending",
            "patch_result",
            "read_failed",
            "stop",
            "status",
        ):
            raise ValueError("Unknown upload action")
        return getattr(self.upload, action)(**kwargs)

    def begin_commit_plan(self):
        from commit_plan import Plan

        if (
            not self.ready
            or self.job is not None
            or self.correction is not None
            or self.reference_loading is not None
        ):
            raise ValueError(
                "Finish or cancel pending workspace operations first"
            )
        self.commit_preparation = Plan(self)
        return {"done": False, "processed": 0, "total": self.window_count}

    def commit_plan_step(self):
        if self.commit_preparation is None:
            raise ValueError("Prepare a commit plan first")
        return self.commit_preparation.step()

    def finish_commit_plan(self):
        summary = self.commit_preparation.summary()
        self.commit_projection = self.commit_preparation
        self.commit_preparation = None
        return summary

    def abort_commit_plan(self):
        self.commit_preparation = None
        gc.collect()
        return True

    def commit_groups(self, **kwargs):
        return self.commit_projection.group_page(**kwargs)

    def commit_observations(self, **kwargs):
        return self.commit_projection.observation_page(**kwargs)

    def commit_operations(self, **kwargs):
        return self.commit_projection.operation_page(**kwargs)

    def bulk_page(self, **kwargs):
        return self.commit_projection.bulk_page(**kwargs)

    def export_page(self, **kwargs):
        return self.commit_projection.export_page(**kwargs)

    def export_metadata(self, **kwargs):
        return self.commit_projection.export_metadata(**kwargs)

    def edit_operation_message(self, operation_id, text):
        self.ensure_editable()
        from provenance import message

        if type(operation_id) is not int or not 0 <= operation_id < len(
            self.provenance
        ):
            raise ValueError("Choose an operation")
        if self.job is not None or self.correction is not None:
            raise ValueError("Finish pending workspace operations first")
        validated = message(text)
        records = list(self.provenance)
        record = {
            **records[operation_id],
            "message": validated,
            "defaultMessage": False,
        }
        records[operation_id] = record
        self.provenance = records
        self.revision += 1
        self.commit_projection = None
        return {"revision": self.revision}

    def persistence_record(self, index):
        from provenance import persistence_record

        return persistence_record(self, index)

    def persistence_page(self, **kwargs):
        from provenance import persistence_page

        return persistence_page(self, **kwargs)

    def correction_quality_values(self):
        if self.correction is None:
            raise ValueError("Preview a correction first")
        return self.correction.new_quality

    def apply_correction(self, commit_message=None):
        if self.correction is None:
            raise ValueError("Preview a correction first")
        return self.correction.commit(self, commit_message)

    def discard_correction(self):
        self.correction = None
        return True

    def reset_workspace(self, confirmed=False):
        self.ensure_editable()
        if confirmed is not True:
            raise ValueError("Confirm reset explicitly")
        if self.job is not None:
            raise ValueError("Wait for QC to finish")
        prepared = dict(
            pending=self.initial_pending(),
            values=self.original_values.copy(),
            current_quality=self.quality.copy(),
            value_tokens={},
            value_modified=np.zeros(self.count, dtype="bool"),
            has_draft=np.zeros(self.count, dtype="bool"),
            quality_pending=np.zeros(self.count, dtype="bool"),
            stale=np.zeros(self.count, dtype="uint8"),
            outcome_states=np.zeros_like(self.outcome_states),
            reason_codes=np.zeros_like(self.reason_codes),
            reason_texts=[""],
            correction=None,
            commit_projection=None,
            commit_preparation=None,
            provenance=[],
            operation_heads=np.full(self.count, -1, dtype="int32"),
            revision=self.revision + 1,
            _predicate_cache=None,
        )
        prepared["values"] = self.original_values.copy()
        for i, token in self.baseline_values.items():
            try:
                prepared["values"][i] = float(json.loads(token))
            except (ValueError, TypeError, OverflowError):
                prepared["values"][i] = np.nan
        prepared["value_tokens"] = dict(self.baseline_values)
        prepared["value_modified"] = np.zeros(self.count, dtype="bool")
        if self.baseline_values:
            prepared["value_modified"][list(self.baseline_values)] = True
        prepared["current_quality"] = self.baseline_quality.copy()
        prepared["has_draft"] = (
            prepared["current_quality"] != self.quality
        ) | prepared["value_modified"]
        prepared["persisted_heads"] = np.full(self.count, -1, dtype="int32")
        pending = np.zeros(self.count, dtype="uint8")
        for code in np.unique(self.baseline_quality):
            mask = self.qualityInfo.get(int(code), {}).get("mask")
            bits = sum(
                1 << slot
                for slot in range(
                    1, len(self.options.get("constraints") or []) + 1
                )
                if mask is None
                or ((int(mask) >> (2 * slot)) & 3) not in (2, 3)
            )
            pending[self.baseline_quality == code] = bits
        prepared["pending"] = pending
        staged = object.__new__(type(self))
        staged.__dict__ = {**self.__dict__, **prepared}
        state = staged.state()
        prepared["_predicate_cache"] = staged._predicate_cache
        self.__dict__.update(prepared)
        return {"state": state}

    def begin_qc(self, slots, scope, commit_message=None):
        self.ensure_editable()
        from local_qc import Job

        if self.job is not None:
            raise ValueError("QC is already running")
        self.job = Job(self, slots, scope, commit_message)
        self.correction = None
        return self.job.progress()

    def qc_step(self):
        return self.job.step()

    def qc_quality_values(self):
        return self.job.new_quality

    def commit_qc(self):
        return self.job.commit()

    def abort_qc(self):
        self.job = None
        gc.collect()
        return True

    def release(self):
        self.__dict__.clear()
        gc.collect()
        self.__init__()
        return {"count": 0, "ready": False, "storageBytes": 0}
