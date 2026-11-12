from calc import UserService, add


def test_add() -> None:
    assert add(2, 3) == 5


def test_get_user_known() -> None:
    assert UserService().get_user(1) == "ada"


def test_get_user_unknown_deliberate_failure() -> None:
    # deliberate failure for run_tests verification
    assert UserService().get_user(2) == "bob"
