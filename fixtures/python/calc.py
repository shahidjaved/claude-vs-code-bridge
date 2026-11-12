def add(a: int, b: int) -> int:
    return a + b


class UserService:
    def __init__(self) -> None:
        self.users: dict[int, str] = {1: "ada"}

    def get_user(self, user_id: int) -> str:
        return self.users.get(user_id, "unknown")
