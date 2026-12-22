"""The synthetic catalog: two invented brands, ten models, one invented retailer.

Everything is derived from one seeded RNG, so a run is reproducible byte for
byte on the same Pillow version. Nothing here describes a real manufacturer,
model or part.

The shape of the data mirrors what the dashboard was built against, so the
same code paths get exercised:

- parts shared across a brand's models (hardware everywhere, most parts between
  a model and its variant);
- supersession: ~10% of parts were replaced by a new number, some twice, and the
  replacements appear on no diagram, only as retailer listings;
- availability split across in_stock / backorder / discontinued;
- repeated callouts (the same screw drawn twice) and, for one brand,
  sub-callouts like "5-1" under an assembly "5";
- model numbers with look-alike characters (0/O, 1/I, 5/S) for the fuzzy
  model search and the rating-plate scanner, and one model number with a "/".
"""
from __future__ import annotations

import random
from dataclasses import dataclass, field

SEED = 20261221
RETAILER = "partshub"
LISTING_URL = "https://example.com/parts/{part_number}"

STATUSES = [("in_stock", 0.80), ("backorder", 0.12), ("discontinued", 0.08)]


@dataclass
class Part:
    number: str
    title: str
    kind: str
    price: float
    status: str
    replaced_by: str | None = None


@dataclass
class Callout:
    number: str
    part: Part
    copies: int = 1


@dataclass
class Diagram:
    id: str
    title: str
    callouts: list[Callout]


@dataclass
class Model:
    brand: str
    number: str
    appliance: str
    diagrams: list[Diagram] = field(default_factory=list)

    @property
    def dirname(self) -> str:
        """Directory-safe model number: "/" can't appear in a path segment."""
        return self.number.replace("/", "-")


@dataclass
class Catalog:
    models: list[Model]
    parts: dict[str, Part]

    def replacement_parts(self) -> list[Part]:
        """Parts that appear on no diagram: the replacements in supersession chains."""
        on_diagrams = {c.part.number for m in self.models for d in m.diagrams for c in d.callouts}
        return [p for n, p in sorted(self.parts.items()) if n not in on_diagrams]


# (brand, model number, appliance, variant-of)
MODELS = [
    ("Norvik", "NVW4510SW0", "washer", None),
    ("Norvik", "NVW4510SW1", "washer", "NVW4510SW0"),
    ("Norvik", "NED5200GR0", "dryer", None),
    ("Norvik", "NRF6800SS2", "refrigerator", None),
    ("Norvik", "NDW3300WH0", "dishwasher", None),
    ("Calden", "CWF219ANB/XAA", "washer", None),
    ("Calden", "CDV40K3000W", "dryer", None),
    ("Calden", "CDV40K3000V", "dryer", "CDV40K3000W"),
    ("Calden", "CRF28T5001SR", "refrigerator", None),
    ("Calden", "CNE63A6511SS", "range", None),
]

# Diagram titles per appliance, each with the parts that sit on it.
SHEETS: dict[str, dict[str, list[str]]] = {
    "washer": {
        "CABINET & TOP PANEL": ["Top panel", "Lid", "Lid hinge", "Lid switch", "Cabinet", "Front panel",
                                "Rear panel", "Leveling leg", "Hinge pin", "Panel clip"],
        "TUB & MOTOR": ["Outer tub", "Inner basket", "Drive motor", "Motor mount", "Shock absorber",
                        "Suspension rod", "Tub seal", "Tub bearing", "Drive pulley", "Drive belt",
                        "Basket nut"],
        "CONTROLS": ["Main control board", "User interface board", "Cycle selector knob", "Temperature knob",
                     "Console", "Pressure switch", "Wire harness", "Button set"],
        "DRAIN PUMP & HOSES": ["Drain pump", "Water inlet valve", "Inlet hose", "Hose clamp", "Pump filter",
                               "Drain hose", "Fill hose", "Hose coupling"],
    },
    "dryer": {
        "CABINET": ["Top panel", "Front panel", "Door", "Door switch", "Door hinge", "Door catch",
                    "Lint screen", "Lint screen housing", "Leveling leg"],
        "DRUM & BELT": ["Drum", "Drive belt", "Idler pulley", "Drum roller", "Drum glide", "Rear drum seal",
                        "Front drum seal", "Blower wheel", "Drive motor"],
        "HEATER & THERMOSTATS": ["Heating element", "Thermal fuse", "High-limit thermostat",
                                 "Cycling thermostat", "Thermistor", "Heater housing", "Terminal block"],
        "CONTROLS": ["Main control board", "Timer", "Cycle selector knob", "Console", "Start switch",
                     "Wire harness"],
    },
    "refrigerator": {
        "CABINET": ["Leveling roller", "Toe grille", "Condenser coil", "Condenser fan motor", "Compressor",
                    "Start relay", "Drain pan", "Top hinge", "Bottom hinge"],
        "DOORS": ["Fresh food door gasket", "Freezer door gasket", "Door bin", "Door handle", "Door shelf",
                  "Door stop", "Hinge cover"],
        "ICE MAKER": ["Ice maker assembly", "Water inlet valve", "Fill tube", "Ice bucket", "Auger motor",
                      "Water filter", "Filter housing"],
        "SHELVES & DRAWERS": ["Glass shelf", "Crisper drawer", "Crisper cover", "Deli drawer", "Drawer slide",
                              "Shelf bracket", "LED light module"],
    },
    "dishwasher": {
        "TUB & DOOR": ["Door gasket", "Door latch", "Door spring", "Door hinge", "Inner door panel",
                       "Detergent dispenser", "Tub", "Vent"],
        "PUMP & MOTOR": ["Circulation pump", "Drain pump", "Wash motor", "Filter assembly", "Lower spray arm",
                         "Upper spray arm", "Heating element", "Float switch"],
        "RACKS": ["Upper rack", "Lower rack", "Rack roller", "Rack adjuster", "Cutlery basket", "Tine row"],
        "CONTROLS": ["Main control board", "Touchpad", "Door switch", "Wire harness", "Thermistor"],
    },
    "range": {
        "COOKTOP": ["Glass cooktop", "Surface element 6 in", "Surface element 8 in", "Infinite switch",
                    "Element terminal block", "Hot-surface light"],
        "OVEN CAVITY": ["Bake element", "Broil element", "Oven sensor", "Oven rack", "Oven light socket",
                        "Light lens", "Cavity insulation"],
        "CONTROLS": ["Main control board", "Surface knob", "Touchpad", "Clock overlay", "Wire harness"],
        "DOOR": ["Outer door glass", "Inner door glass", "Door hinge", "Door gasket", "Door handle",
                 "Door lock motor"],
    },
}

# Fasteners and odds and ends: shared by every model of a brand, as in real
# parts lists, and the main source of callout count on a sheet.
HARDWARE = ["Screw, #8 x 1/2 in", "Screw, hex 1/4-20", "Nut, hex", "Washer, flat", "Retaining clip",
            "Grommet", "Mounting bracket", "Spacer", "Wire tie", "Wiring label", "Bumper", "Foam pad",
            "Insulation", "Ground strap", "Snap rivet"]

KIND_WORDS = [
    ("board", ["board", "touchpad", "timer", "overlay"]),
    ("motor", ["motor", "pump", "compressor", "valve", "ice maker"]),
    ("hose", ["hose", "tube", "belt", "harness", "seal", "gasket", "strap", "coil"]),
    ("round", ["knob", "pulley", "roller", "wheel", "filter", "bearing", "fuse", "light", "element", "glide",
               "thermostat", "thermistor", "sensor", "socket", "lens"]),
    ("panel", ["panel", "door", "lid", "cabinet", "glass", "shelf", "rack", "drawer", "tub", "drum", "basket",
               "cooktop", "console", "grille", "bin", "cover", "housing", "pan", "screen", "dispenser",
               "insulation", "arm", "bucket", "row"]),
]

PRICE_BY_KIND = {"board": (118, 329), "motor": (54, 268), "panel": (22, 185), "hose": (9, 64),
                 "round": (7, 48), "small": (1.5, 16)}


def kind_of(title: str) -> str:
    low = title.lower()
    for kind, words in KIND_WORDS:
        if any(w in low for w in words):
            return kind
    return "small"


class _Builder:
    def __init__(self, seed: int):
        self.rng = random.Random(seed)
        self.parts: dict[str, Part] = {}
        self._by_key: dict[tuple, Part] = {}

    def _status(self) -> str:
        r, acc = self.rng.random(), 0.0
        for status, p in STATUSES:
            acc += p
            if r < acc:
                return status
        return STATUSES[-1][0]

    def _number(self, brand: str) -> str:
        while True:
            if brand == "Norvik":
                n = f"N{self.rng.randrange(10_000_000, 100_000_000)}"
            else:
                n = f"CD{self.rng.randint(10, 99)}-{self.rng.randint(10_000, 99_999)}{self.rng.choice('ABCDEFGHJK')}"
            if n not in self.parts:
                return n

    def _new_part(self, brand: str, title: str) -> Part:
        kind = kind_of(title)
        lo, hi = PRICE_BY_KIND[kind]
        part = Part(self._number(brand), title, kind, round(self.rng.uniform(lo, hi), 2), self._status())
        self.parts[part.number] = part
        return part

    def part(self, key: tuple, brand: str, title: str) -> Part:
        """One part per key, so the same key on another model reuses the number."""
        if key not in self._by_key:
            self._by_key[key] = self._new_part(brand, title)
        return self._by_key[key]

    def supersede(self, share: float = 0.10, second_hop: float = 0.2) -> None:
        """Replace ~share of parts with a new number; some replacements are replaced again."""
        originals = [p for p in sorted(self.parts.values(), key=lambda p: p.number) if p.kind != "small"]
        for part in self.rng.sample(originals, round(len(originals) * share)):
            hops = 2 if self.rng.random() < second_hop else 1
            current = part
            for _ in range(hops):
                brand = "Norvik" if current.number.startswith("N") else "Calden"
                new = self._new_part(brand, current.title)
                new.price = round(current.price * self.rng.uniform(1.0, 1.25), 2)
                current.replaced_by = new.number
                current.status = "discontinued"  # the old number is no longer sold
                current = new


def _callout_numbers(brand: str, sheet_index: int, count: int, rng: random.Random) -> list[str]:
    """Norvik numbers each sheet in its own hundred (101, 102 ...); Calden counts
    from 1 and numbers an assembly's pieces as sub-callouts (5-1, 5-2 ...)."""
    if brand == "Norvik":
        base = 100 * (sheet_index + 1)
        nums, n = [], base
        while len(nums) < count:
            n += rng.choice([1, 1, 1, 1, 2])  # the occasional skipped number
            nums.append(str(n))
        return nums
    nums, n = [], 0
    while len(nums) < count:
        n += 1
        nums.append(str(n))
        if rng.random() < 0.12 and len(nums) < count - 2:
            subs = rng.randint(2, 3)
            nums.extend(f"{n}-{k}" for k in range(1, subs + 1))
    return nums[:count]


def build_catalog(seed: int = SEED) -> Catalog:
    b = _Builder(seed)
    rng = b.rng
    models: dict[str, Model] = {}
    set_counter = {"Norvik": 0, "Calden": 0}

    for brand, number, appliance, variant_of in MODELS:
        model = Model(brand, number, appliance)
        base = models.get(variant_of) if variant_of else None
        sheets = list(SHEETS[appliance].items())
        chosen = [s for s in sheets if base is None or s[0] in {d.title for d in base.diagrams}]
        if base is None:
            chosen = sheets[: rng.choice([3, 4])]

        set_counter[brand] += 1
        prefix = "NV24" if brand == "Norvik" else "CD31"
        set_id = f"{prefix}{set_counter[brand]:02d}{rng.randint(10, 99)}"

        for i, (title, names) in enumerate(chosen):
            target = rng.randint(12, 30)
            # Sheet parts first, then hardware until the sheet reaches its size.
            pool = [(n, False) for n in names]
            hardware = rng.sample(HARDWARE, len(HARDWARE))
            pool += [(h, True) for h in hardware]
            pool = pool[:target]
            numbers = _callout_numbers(brand, i, len(pool), rng)

            callouts = []
            for (name, is_hw), num in zip(pool, numbers):
                if is_hw:
                    key = (brand, "hw", name)
                elif base is not None and rng.random() < 0.15:
                    key = (brand, appliance, title, name, number)  # changed in the variant
                else:
                    key = (brand, appliance, title, name)
                part = b.part(key, brand, name)
                copies = rng.choice([2, 2, 3]) if is_hw and rng.random() < 0.35 else 1
                callouts.append(Callout(num, part, copies))
            model.diagrams.append(Diagram(f"{set_id}-{i + 1:05d}", title, callouts))
        models[number] = model

    b.supersede()
    return Catalog(list(models.values()), b.parts)
