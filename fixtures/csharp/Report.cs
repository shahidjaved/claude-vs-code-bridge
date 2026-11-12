namespace Fixture;

public static class Report
{
    public static string Summary(int[] values)
    {
        int total = 0;
        foreach (var v in values)
        {
            total = Calculator.Add(total, v);
        }
        return $"total={total}";
    }
}
