static int Accumulate(int[] values)
{
    var total = 0;
    foreach (var v in values)
    {
        total += v;
    }
    return total;
}

if (args.Length > 0 && args[0] == "exception")
{
    ExceptionDemo.Run();
    return;
}

var data = new[] { 1, 2, 3, 4 };
var result = Accumulate(data);
Console.WriteLine($"result={result}");
