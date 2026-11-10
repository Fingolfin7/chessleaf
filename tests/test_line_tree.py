import chess
import pytest
from server.line_tree import validate_model_tree, parse_local_excerpt

FEN = chess.STARTING_FEN.replace("KQkq", "-")

def node(key, parent, move, main=True, quote=None):
    return {"id": key, "parentId": parent, "move": move, "quote": quote or move, "isMainline": main}

def proposal(nodes, transcript=None, unresolved=None):
    return {"transcript": transcript or " ".join(n["quote"] for n in nodes), "nodes": nodes, "unresolved": unresolved or []}

def test_model_branch_parent_controls_position_not_linear_move_order():
    nodes = [node("1", None, "e4"), node("2", "1", "e5"), node("3", "2", "Nf3"),
             node("4", "2", "Bc4", False), node("5", "4", "Nf6"), node("6", "3", "Nc6")]
    result = validate_model_tree(proposal(nodes), FEN)
    assert not result["errors"]
    assert [m["san"] for m in result["moves"]] == ["e4", "e5", "Nf3", "Nc6"]
    alternative = result["moves"][2]["variations"][0]
    assert [m["san"] for m in alternative["moves"]] == ["Bc4", "Nf6"]
    assert chess.Board(alternative["startFen"]).turn == chess.WHITE
    board = chess.Board(FEN)
    for san in ["e4", "e5", "Bc4", "Nf6"]: board.push_san(san)
    assert alternative["moves"][-1]["fen"] == board.fen()

def test_forward_references_and_nested_alternatives_are_resolved():
    nodes = [node("c", "b", "Nf3"), node("b", "a", "e5"), node("a", None, "e4"),
             node("d", "a", "c5", False), node("e", "d", "Nf3"), node("f", "d", "Nc3", False)]
    result = validate_model_tree(proposal(nodes), FEN)
    assert not result["errors"]
    sideline = result["moves"][1]["variations"][0]["moves"]
    assert sideline[0]["san"] == "c5"
    assert sideline[1]["variations"][0]["moves"][0]["san"] == "Nc3"

def test_illegal_move_and_descendants_never_enter_playable_tree():
    result = validate_model_tree(proposal([node("a", None, "e4"),node("b", "a", "e4"),node("c", "b", "Nf3")]), FEN)
    assert [m["san"] for m in result["moves"]] == ["e4"]
    assert {e["code"] for e in result["errors"]} == {"illegal_move", "unresolved_parent"}

@pytest.mark.parametrize("nodes", [
    [node("a", "b", "e4"), node("b", "a", "e5")],
    [node("a", "missing", "e4")],
    [node("a", None, "e4"), node("a", None, "d4")],
])
def test_broken_graphs_cannot_create_positions(nodes):
    result = validate_model_tree(proposal(nodes), FEN)
    assert not result["moves"] and result["errors"]

def test_unquoted_moves_are_rejected():
    raw = proposal([node("a", None, "e4", quote="invented source")], transcript="The passage is unclear.")
    result = validate_model_tree(raw, FEN)
    assert not result["moves"] and result["errors"][0]["code"] == "unsupported_source"

def test_model_supplied_fen_is_not_accepted():
    raw = proposal([node("a", None, "e4")]); raw["nodes"][0]["fen"] = FEN
    with pytest.raises(ValueError, match="structure"): validate_model_tree(raw, FEN)

def test_branch_order_conflicts_remain_visible_for_review():
    result = validate_model_tree(proposal([node("a", None, "e4"),node("b", None, "d4")]), FEN)
    assert result["errors"][0]["code"] == "branch_order"
    assert result["moves"] == []

def test_uci_descriptive_and_refused_source_are_handled():
    raw=proposal([node("a",None,"e2e4",quote="P-K4"),node("b","a","P-K4")],unresolved=[{"quote":"unclear", "reason":"The next symbol is unreadable."}])
    result=validate_model_tree(raw,FEN)
    assert [m["san"] for m in result["moves"]] == ["e4","e5"]
    assert result["errors"][0]["code"] == "source_ambiguous"

def test_local_prose_filter_preserves_variations_and_illegal_stops():
    result=parse_local_excerpt("The author suggests 1. e4 e5 2. Nf3 (2. Bc4 Nf6) Nc6",FEN)
    assert not result["errors"]
    assert result["moves"][2]["variations"][0]["moves"][0]["san"] == "Bc4"
    result=parse_local_excerpt("The line is 1. e4 e4 2. Nf3",FEN)
    assert len(result["moves"]) == 1 and result["errors"]

def test_empty_or_invalid_initial_position_is_not_repaired_by_model():
    with pytest.raises(ValueError): validate_model_tree(proposal([]),"8/8/8/8/8/8/8/8 w - - 0 1")

def test_legal_hallucinated_continuation_cannot_reuse_unrelated_quote():
    nodes=[node("a",None,"e2e4",quote="e4"),node("b","a","g8f6",quote="e4"),node("c","b","d2d4",quote="e4")]
    result=validate_model_tree(proposal(nodes,transcript="1. e4"),FEN)
    assert [m["san"] for m in result["moves"]] == ["e4"]
    assert any(e["code"]=="unsupported_move" for e in result["errors"])

def test_each_move_quote_uses_a_distinct_printed_occurrence():
    nodes=[node("a",None,"Nf3"),node("b","a","Nf6"),node("c","b","Ng1"),node("d","c","Ng8"),node("e","d","Nf3")]
    result=validate_model_tree(proposal(nodes,transcript="Nf3 Nf6 Ng1 Ng8 Nf3"),FEN)
    assert not result["errors"]
    assert [m["offset"] for m in result["moves"]]==[0,4,8,12,16]
    result=validate_model_tree(proposal(nodes,transcript="Nf3 Nf6 Ng1 Ng8"),FEN)
    assert len(result["moves"])==4 and result["errors"][-1]["code"]=="reused_source"
