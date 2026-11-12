def accumulate(values: list[int]) -> int:
    total = 0
    for v in values:
        total += v
    return total


def main() -> None:
    data = [1, 2, 3, 4]
    result = accumulate(data)
    print(f"result={result}")


if __name__ == "__main__":
    main()
