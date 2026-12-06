"""Emergency contacts by place (owner decision 2026-12-06, at the clinical lead's request).

The phone numbers a person sees -- on the red emergency button, and in the
approved safety texts as {EMERGENCIA} and {S4_extra} -- are those of the place
the interview is held from: the country and region the edge reads from the
connection's IP when the interview starts (ADR 0033). The IP itself never
reaches Morpheo; only the codes do, and they are stored with the interview.

`clinical/emergency_contacts.json` is the directory: official numbers only, each
with its source. The loader fails loudly if a number has no https source, a
label is missing in a language, or a crisis line lacks the words the safety text
needs. A place the directory does not know, or a connection that could not be
placed, gets `unknown` (112). An interview started before places existed has no
place and keeps Spain's numbers, as it always had.
"""

from __future__ import annotations

import copy
import json
import re
from collections.abc import Mapping
from dataclasses import dataclass, replace
from functools import lru_cache
from pathlib import Path
from typing import Any

from morpheo.funnel.artifact import FunnelArtifact, FunnelArtifactError

DIRECTORY_FILE = Path(__file__).resolve().parents[3] / "clinical" / "emergency_contacts.json"
LOCALES = ("es", "ca", "en", "fr")
KINDS = ("emergency", "health", "crisis")
LEGACY_COUNTRY = "ES"
UNKNOWN = "--"
_COUNTRY = re.compile(r"^[A-Z]{2}$")
_REGION = re.compile(r"^[A-Z]{2}-[A-Z0-9]{1,3}$")
# Digits and spaces; a leading "*" for short codes such as Chile's *4141.
_NUMBER = re.compile(r"^\*?[0-9][0-9 ]{1,15}$")


@dataclass(frozen=True)
class Contact:
    number: str
    kind: str
    label: str


@dataclass(frozen=True)
class Place:
    """Where an interview is held from: codes only, never an address or an IP."""

    country: str | None  # ISO 3166-1 alpha-2, "--" when it could not be placed
    region: str | None  # ISO 3166-2, e.g. "ES-CT"

    @property
    def legacy(self) -> bool:
        return self.country is None


LEGACY = Place(None, None)


def parse_place(value: str | None) -> Place:
    """The edge's place header: "ES-CT", "FR" or "--" (not placed). Anything else: not placed."""
    if value is None or not value.strip():
        return Place(UNKNOWN, None)
    value = value.strip().upper()
    if _REGION.match(value):
        return Place(value[:2], value)
    if _COUNTRY.match(value):
        return Place(value, None)
    return Place(UNKNOWN, None)


@dataclass(frozen=True)
class Directory:
    raw: Mapping[str, Any]

    def _entry(self, place: Place) -> Mapping[str, Any]:
        country = LEGACY_COUNTRY if place.legacy else place.country
        entry: Mapping[str, Any] | None = self.raw["countries"].get(country or "")
        return entry if entry is not None else self.raw["unknown"]

    def known(self, place: Place) -> bool:
        return place.legacy or (place.country or "") in self.raw["countries"]

    def contacts(self, place: Place, locale: str) -> list[Contact]:
        """The numbers to show, emergency first, then the region's, then the crisis line."""
        entry = self._entry(place)
        listed = list(entry["contacts"])
        region = (entry.get("regions") or {}).get(place.region or "")
        if region is not None:
            listed[1:1] = region["contacts"]
        return [Contact(c["number"], c["kind"], c["name"][locale]) for c in listed]

    def resources(self, place: Place, locale: str) -> dict[str, str | None]:
        """What the approved safety texts say as {EMERGENCIA} and {S4_extra}."""
        entry = self._entry(place)
        crisis = entry.get("crisis")
        return {
            "EMERGENCIA": str(entry["emergency"]),
            "S4_extra": None if crisis is None else str(crisis["s4"][locale]),
        }


def _check_contact(contact: Mapping[str, Any], where: str, needs_source: bool) -> None:
    if not _NUMBER.match(str(contact.get("number", ""))):
        raise FunnelArtifactError(f"{where}: not a phone number: {contact.get('number')!r}")
    if contact.get("kind") not in KINDS:
        raise FunnelArtifactError(f"{where}: kind must be one of {KINDS}")
    if set(contact.get("name", {})) != set(LOCALES):
        raise FunnelArtifactError(f"{where}: a name in each of {LOCALES}")
    if needs_source and not str(contact.get("source", "")).startswith("https://"):
        raise FunnelArtifactError(f"{where}: no official https source")


def _check_country(code: str, entry: Mapping[str, Any]) -> None:
    where = f"emergency {code}"
    contacts = entry["contacts"]
    for contact in contacts:
        _check_contact(contact, where, needs_source=True)
    if not contacts or contacts[0]["kind"] != "emergency":
        raise FunnelArtifactError(f"{where}: the emergency number comes first")
    if contacts[0]["number"] != entry["emergency"]:
        raise FunnelArtifactError(f"{where}: the first contact is not {entry['emergency']}")
    crisis = entry.get("crisis")
    if crisis is not None:
        if set(crisis["s4"]) != set(LOCALES):
            raise FunnelArtifactError(f"{where}: the crisis line's text in each of {LOCALES}")
        listed = {c["number"] for c in contacts if c["kind"] == "crisis"}
        if crisis["number"] not in listed:
            raise FunnelArtifactError(f"{where}: crisis line {crisis['number']} is not listed")
        for locale, text in crisis["s4"].items():
            if not text.startswith(crisis["number"]):
                raise FunnelArtifactError(f"{where}: s4 {locale} must start with the number")
    regions = entry.get("regions") or {}
    if regions and "https://" not in str(entry.get("regions_source", "")):
        raise FunnelArtifactError(f"{where}: regions without an official source")
    for region, spec in regions.items():
        if not _REGION.match(region) or not region.startswith(code + "-"):
            raise FunnelArtifactError(f"{where}: bad region code {region!r}")
        for contact in spec["contacts"]:
            _check_contact(contact, f"{where} {region}", needs_source=False)


def parse(raw: Mapping[str, Any]) -> Directory:
    if set(raw["kinds"]) != set(KINDS):
        raise FunnelArtifactError(f"emergency: kinds must be {KINDS}")
    for kind, labels in raw["kinds"].items():
        if set(labels) != set(LOCALES):
            raise FunnelArtifactError(f"emergency: kind {kind} needs a label in {LOCALES}")
    if LEGACY_COUNTRY not in raw["countries"]:
        raise FunnelArtifactError(f"emergency: {LEGACY_COUNTRY} is required (older interviews)")
    for code, entry in raw["countries"].items():
        if not _COUNTRY.match(code):
            raise FunnelArtifactError(f"emergency: bad country code {code!r}")
        _check_country(code, entry)
    if raw["unknown"].get("crisis") is not None:
        raise FunnelArtifactError("emergency: an unknown place has no crisis line to name")
    _check_country(UNKNOWN, raw["unknown"])
    return Directory(raw)


def load(path: Path = DIRECTORY_FILE) -> Directory:
    return parse(json.loads(path.read_text(encoding="utf-8")))


@lru_cache(maxsize=1)
def directory() -> Directory:
    return load()


_PLACED: dict[tuple[int, str | None, str | None], FunnelArtifact] = {}


def placed(artifact: FunnelArtifact, place: Place) -> FunnelArtifact:
    """The artifact with the place's numbers as its resources (cached per place).

    The approved texts read {EMERGENCIA} and {S4_extra} from the artifact's
    resources, and the final-text check takes them as approved fragments: so the
    whole engine speaks of this place's numbers, and nothing else changes.
    """
    key = (id(artifact), place.country, place.region)
    if key not in _PLACED:
        raw = copy.deepcopy(dict(artifact.raw))
        raw["engine"]["resources"].update(directory().resources(place, artifact.locale))
        _PLACED[key] = replace(artifact, raw=raw)
    return _PLACED[key]


__all__ = [
    "LEGACY",
    "UNKNOWN",
    "Contact",
    "Directory",
    "Place",
    "directory",
    "parse_place",
    "placed",
]
