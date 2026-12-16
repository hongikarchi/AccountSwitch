using System;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using Rhino;
using Rhino.PlugIns;

[assembly: Guid("11968232-85ed-49e2-8d04-c4020037a7d6")]

namespace AccountSwitch;

public sealed class RhinoControl : PlugIn
{
    private ControlPipe pipe;
    public override PlugInLoadTime LoadTime => PlugInLoadTime.AtStartup;

    protected override LoadReturnCode OnLoad(ref string errorMessage)
    {
        try
        {
            pipe = new ControlPipe("rhino", Steps.Execute);
            return LoadReturnCode.Success;
        }
        catch (Exception e)
        {
            errorMessage = "Rhino 연결을 준비하지 못했습니다. " + e.Message;
            return LoadReturnCode.ErrorShowDialog;
        }
    }

    protected override void OnShutdown() => pipe?.Dispose();
}

internal static class Steps
{
    // Accessed only on the Rhino thread. Reuse one build, with fresh I/O per call.
    private static (string Language, string Source) lastScript;
    private static object lastBuild;

    public static string Execute(string language, string source)
    {
        var step = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
        RhinoApp.InvokeOnUiThread(new Action(() =>
        {
            try
            {
                if (RhinoApp.IsClosing || RhinoDoc.ActiveDoc == null)
                    throw new InvalidOperationException("Rhino에서 문서를 여십시오.");
                step.SetResult(Run(language, source));
            }
            catch (Exception e) { step.SetException(e); }
        }));
        return step.Task.GetAwaiter().GetResult();
    }

    // Rhino ships the script engine separately from its RhinoCommon SDK.
    // Resolve the host's own engine to avoid loading another Python runtime.
    private static object CreateCode(Assembly assembly, string language, string source)
    {
        string name = language switch
        {
            "python" => "Python3",
            "csharp" => "CSharp",
            _ => throw new ArgumentException("Rhino에서는 Python 또는 C#을 선택하십시오.")
        };
        // At startup the Yak listener can be the first caller of RhinoCode.
        // Load just this language without starting the script server.
        var specType = assembly.GetType("Rhino.Runtime.Code.Languages.LanguageSpec", true);
        var spec = specType.GetProperty(name).GetValue(null);
        Assembly.Load("RhinoCodePlatform.Rhino3D").GetType("RhinoCodePlatform.Rhino3D.Registrar", true)
            .GetMethod("StartScriptingLanguages", new[] { specType, typeof(bool) })
            .Invoke(null, new object[] { spec, false });
        var languages = assembly.GetType("Rhino.Runtime.Code.RhinoCode", true)
            .GetProperty("Languages").GetValue(null);
        var engine = languages.GetType().GetMethod("QueryLatest", new[] { specType })
            .Invoke(languages, new[] { spec }) ??
            throw new InvalidOperationException($"Rhino에서 {name}을 시작하지 못했습니다.");
        string script = language == "python" ? source :
            "using System;\nusing Rhino;\nusing Rhino.Geometry;\n" +
            "string Step(RhinoDoc doc) {\n" + source + "\n}\nConsole.Write(Step(RhinoDoc.ActiveDoc));";
        return assembly.GetType("Rhino.Runtime.Code.Languages.ILanguage", true)
            .GetMethod("CreateCode", new[] { typeof(string) }).Invoke(engine, new object[] { script });
    }

    private static string Run(string language, string source)
    {
        var assembly = Assembly.Load("Rhino.Runtime.Code");
        var contextType = assembly.GetType("Rhino.Runtime.Code.Execution.RunContext", true);
        using var output = new MemoryStream();
        using var error = new MemoryStream();
        dynamic context = Activator.CreateInstance(contextType, false, false);
        context.RecordDocumentUndo = false;
        context.OutputStream = output;
        context.ErrorStream = error;
        if (language == "python")
        {
            context.AutoApplyParams = true;
            context.Outputs["result"] = null;
        }
        try
        {
            var code = lastScript == (language, source) && lastBuild != null
                ? lastBuild : CreateCode(assembly, language, source);
            code.GetType().GetMethod("Run", new[] { contextType }).Invoke(code, new object[] { context });
            lastBuild = code;
            lastScript = (language, source);
        }
        catch (TargetInvocationException e)
        {
            Exception cause = e.GetBaseException();
            var diagnosis = cause.GetType().GetProperty("Diagnosis")?.GetValue(cause);
            throw new InvalidOperationException(diagnosis?.ToString() ?? cause.Message);
        }
        if (error.Length != 0)
            throw new InvalidOperationException(Encoding.UTF8.GetString(error.ToArray()));
        string text = Encoding.UTF8.GetString(output.ToArray());
        if (language == "python") text += Convert.ToString((object)context.Outputs.Get("result"));
        return text;
    }
}
