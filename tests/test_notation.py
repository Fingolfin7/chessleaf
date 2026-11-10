import chess

from server.notation import parse_line


def uci(result):
    return [move["uci"] for move in result["moves"]]


def test_standard_algebraic_and_attached_move_numbers():
    result = parse_line("1.e4 e5 2.Nf3 Nc6 3.Bb5 a6")
    assert not result["errors"]
    assert uci(result) == ["e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "a7a6"]
    assert result["startFen"] == chess.STARTING_FEN


def test_figurines_and_editorial_annotations():
    result = parse_line("1. e4 e5 2. ♘f3! ♞c6?! 3. ♗b5")
    assert not result["errors"]
    assert result["moves"][-1]["san"] == "Bb5"


def test_optional_figurine_pawn_and_black_kingside_knight():
    result = parse_line("♙e4 ♟e5 N-KB3 N-KB3")
    assert not result["errors"]
    assert uci(result) == ["e2e4", "e7e5", "g1f3", "g8f6"]


def test_ambiguous_descriptive_file_is_reported():
    result = parse_line("N-B3")
    assert result["errors"][0]["code"] == "ambiguous"
    assert set(result["errors"][0]["candidates"]) == {"g1f3", "b1c3"}


def test_descriptive_black_uses_own_rank_perspective():
    result = parse_line("1. P-K4 P-K4 2. N-KB3 Kt-QB3 3. B-N5 P-QR3")
    assert not result["errors"]
    assert uci(result) == ["e2e4", "e7e5", "g1f3", "b8c6", "f1b5", "a7a6"]


def test_descriptive_unique_capture():
    result = parse_line("P-K4 P-Q4 PxP")
    assert not result["errors"]
    assert uci(result)[-1] == "e4d5"


def test_ambiguous_descriptive_capture_does_not_guess():
    fen = "4k3/8/8/3p4/2P1P3/8/8/4K3 w - - 0 1"
    result = parse_line("PxP K-K2", fen)
    assert not result["moves"]
    assert result["errors"][0]["code"] == "ambiguous"
    assert set(result["errors"][0]["candidates"]) == {"c4d5", "e4d5"}


def test_descriptive_capture_square_disambiguates():
    fen = "4k3/8/8/3p4/2P1P3/8/8/4K3 w - - 0 1"
    result = parse_line("P/QB4xQ5", fen)
    assert not result["errors"]
    assert uci(result) == ["c4d5"]


def test_descriptive_en_passant():
    board = chess.Board()
    for san in ["e4", "a6", "e5", "d5"]:
        board.push_san(san)
    result = parse_line("PxP e.p.", board.fen())
    assert not result["errors"]
    assert uci(result) == ["e5d6"]


def test_descriptive_promotion():
    result = parse_line("P-K8=Q", "k7/4P3/8/8/8/8/8/7K w - - 0 1")
    assert not result["errors"]
    assert uci(result) == ["e7e8q"]


def test_castling_zeroes_and_check_annotation():
    fen = "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1"
    result = parse_line("0-0 0-0-0", fen)
    assert not result["errors"]
    assert uci(result) == ["e1g1", "e8c8"]


def test_nested_variations_replace_previous_move():
    result = parse_line("1. e4 e5 (1... c5 2. Nf3 (2. Nc3) d6) 2. Nf3")
    assert not result["errors"]
    assert uci(result) == ["e2e4", "e7e5", "g1f3"]
    alternate = result["moves"][1]["variations"][0]
    assert uci(alternate) == ["c7c5", "g1f3", "d7d6"]
    nested = alternate["moves"][1]["variations"][0]
    assert uci(nested) == ["b1c3"]


def test_invalid_variation_does_not_poison_main_line():
    result = parse_line("e4 e5 (c5 Nf9) Nf3")
    assert uci(result) == ["e2e4", "e7e5", "g1f3"]
    assert result["errors"][0]["token"] == "Nf9"


def test_comments_results_and_nags():
    result = parse_line("1. e4 {a comment} $1 e5 ; rest of line\n2. Nf3 1-0 prose ignored")
    assert not result["errors"]
    assert uci(result) == ["e2e4", "e7e5", "g1f3"]


def test_illegal_move_stops_branch_instead_of_advancing_turn():
    result = parse_line("e4 e6 e5 e5 Nf3")
    assert len(result["moves"]) == 3
    assert result["errors"][0]["code"] == "illegal"
    assert result["errors"][0]["token"] == "e5"


def test_unknown_prose_returns_source_offset():
    result = parse_line("1.e4 therefore e5")
    assert uci(result) == ["e2e4"]
    assert result["errors"][0]["offset"] == 5
    assert result["errors"][0]["code"] == "unrecognized"


def test_bad_fen_is_structured_error():
    result = parse_line("e4", "not a fen")
    assert result["errors"][0]["code"] == "invalid_fen"


def test_unclosed_and_orphan_variations_report_errors():
    assert parse_line("e4 (d4")["errors"][0]["code"] == "unclosed_variation"
    assert parse_line("(e4)")["errors"][0]["code"] == "orphan_variation"


def test_null_moves_rejected():
    assert parse_line("--")["errors"][0]["code"] == "unsupported"
