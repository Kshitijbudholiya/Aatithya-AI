import logging
import re

from . import config

log = logging.getLogger(__name__)

_collection = None


def collection():
    global _collection
    if _collection is None:
        import chromadb
        from chromadb.utils import embedding_functions

        client = chromadb.PersistentClient(path=str(config.value("CHROMA_DIR", config.BASE_DIR / "chroma_db")))
        embed = embedding_functions.SentenceTransformerEmbeddingFunction(
            model_name=config.value("EMBEDDING_MODEL", "paraphrase-multilingual-MiniLM-L12-v2")
        )
        _collection = client.get_or_create_collection(
            name=config.value("CHROMA_COLLECTION", "hotel_knowledge"),
            embedding_function=embed,
            metadata={"hnsw:space": "cosine"},
        )
    return _collection


SENTENCE_BREAK = re.compile(r"(?<=[।.?!])\s+|\n+")


def _chunks(text):
    limit = config.value("RAG_CHUNK_CHARS", 600, int)
    pieces = [p.strip() for p in SENTENCE_BREAK.split(text or "") if p.strip()]
    chunks, current = [], ""
    for piece in pieces:
        if current and len(current) + len(piece) + 1 > limit:
            chunks.append(current)
            current = ""
        current = f"{current} {piece}".strip()
    if current:
        chunks.append(current)
    return chunks or [""]


def _indexable(entry):
    return entry.flags == "c" and entry.is_enabled


def _delete_chunks(col, entry_id):
    col.delete(where={"entry_id": int(entry_id)})


def _add_chunks(col, entry):
    chunks = _chunks(entry.content)
    col.add(
        ids=[f"{entry.id}:{n}" for n in range(len(chunks))],
        documents=[f"{entry.title}\n{c}\n{entry.tags}".strip() for c in chunks],
        metadatas=[{
            "entry_id": entry.id, "chunk": n, "branch_id": entry.branch_id or 0,
            "category": entry.category, "title": entry.title, "content": c,
        } for n, c in enumerate(chunks)],
    )


def upsert_entry(entry):
    col = collection()
    _delete_chunks(col, entry.id)
    if _indexable(entry):
        _add_chunks(col, entry)


def remove_entry(entry_id):
    _delete_chunks(collection(), entry_id)


def sync_all():
    from ..models import KnowledgeEntry

    col = collection()
    entries = list(KnowledgeEntry.objects.filter(flags="c", is_enabled=True))
    wanted = {e.id for e in entries}
    indexed = {int(m["entry_id"]) for m in col.get(include=["metadatas"])["metadatas"]}
    stale = sorted(indexed - wanted)
    for entry_id in stale:
        _delete_chunks(col, entry_id)
    for entry in entries:
        upsert_entry(entry)
    KnowledgeEntry.objects.filter(id__in=wanted).update(status="published")
    return {"indexed": len(entries), "removed": len(stale)}


def search(question, branch_id=None, top_k=None, max_distance=None):
    col = collection()
    total = col.count()
    if not total or not str(question).strip():
        return []
    top_k = top_k or config.value("RAG_TOP_K", 3, int)
    max_distance = max_distance if max_distance is not None else config.value("RAG_MAX_DISTANCE", 0.75, float)
    where = {"branch_id": {"$in": [int(branch_id), 0]}} if branch_id else None
    res = col.query(query_texts=[question], n_results=min(top_k * 3, total), where=where)
    hits, seen = [], set()
    for meta, dist in zip(res["metadatas"][0], res["distances"][0]):
        if dist > max_distance or meta["entry_id"] in seen:
            continue
        seen.add(meta["entry_id"])
        hits.append({
            "id": meta["entry_id"], "title": meta["title"], "category": meta["category"],
            "content": meta["content"], "distance": round(float(dist), 3),
        })
        if len(hits) >= top_k:
            break
    return hits


def safe_upsert(entry):
    try:
        upsert_entry(entry)
        return True
    except Exception as exc:
        log.warning("RAG index update failed for entry %s: %s", entry.id, exc)
        return False


def safe_remove(entry_id):
    try:
        remove_entry(entry_id)
    except Exception as exc:
        log.warning("RAG index removal failed for entry %s: %s", entry_id, exc)
