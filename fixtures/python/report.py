from calc import add


def report(values: list[int]) -> str:
    total = 0
    for v in values:
        total = add(total, v)
    return f"total={total}"
