using System;
using System.Text;

namespace Fixture;

public static class Program
{
    public static void Main()
    {
        int total = Calculator.Add(1, 2);
        string label = Calculator.Add(3, 4); // deliberate type error: CS0029
        Console.WriteLine($"{total} {label} {Report.Summary(new[] { 1, 2 })}");
    }
}
