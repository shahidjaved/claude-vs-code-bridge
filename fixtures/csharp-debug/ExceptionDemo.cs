public static class ExceptionDemo
{
    static int[] Parse(string[] values)
    {
        var result = new int[values.Length];
        for (var i = 0; i < values.Length; i++)
        {
            try { result[i] = int.Parse(values[i]); }
            catch (FormatException) { result[i] = 0; }
        }
        return result;
    }

    static int Ratio(int a, int b) => a / b;

    public static void Run()
    {
        var nums = Parse(new[] { "4", "x", "2" });
        Console.WriteLine($"parsed {string.Join(",", nums)}");
        Console.WriteLine(Ratio(nums[0], nums[1]));
    }
}
