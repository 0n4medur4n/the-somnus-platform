"""Morpheo Kids: the paediatric funnel (protocol v0.4).

A separate engine from the adult embudo. It loads
``clinical/Morpheo_Kids_v04.json`` and evaluates it. It does not score, diagnose,
or choose urgency with a model. Free text is interpreted only after a caregiver
confirms it; the final wording may be rephrased from approved sentences.
"""

from morpheo.kids.artifact import KidsArtifact, kids_artifact
from morpheo.kids.engine import Snapshot, evaluate, synthetic_session

__all__ = ["KidsArtifact", "Snapshot", "evaluate", "kids_artifact", "synthetic_session"]
