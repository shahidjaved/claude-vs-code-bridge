def parse(values: list[str]) -> list[int]:
    out: list[int] = []
    for v in values:
        try:
            out.append(int(v))
        except ValueError:
            out.append(0)
    return out


def ratio(a: int, b: int) -> float:
    return a / b


def main() -> None:
    nums = parse(["4", "x", "2"])
    print("parsed", nums)
    print(ratio(nums[0], nums[1]))


if __name__ == "__main__":
    main()
