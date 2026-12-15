using System;
using System.CodeDom.Compiler;
using System.Collections.Generic;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Windows.Forms;
using Microsoft.CSharp;
using ZwSoft.ZwCAD.ApplicationServices;
using ZwSoft.ZwCAD.DatabaseServices;
using ZwSoft.ZwCAD.Runtime;
using App = ZwSoft.ZwCAD.ApplicationServices.Application;

[assembly: ExtensionApplication(typeof(AccountSwitch.ZwControl))]

namespace AccountSwitch
{
    public sealed class ZwControl : IExtensionApplication
    {
        private delegate string Step(Document doc, Action<Action<Transaction>> edit);
        private readonly Dictionary<string, Step> steps = new Dictionary<string, Step>();
        private Control ui;
        private ControlPipe pipe;

        public void Initialize()
        {
            ui = new Control();
            ui.CreateControl();
            pipe = new ControlPipe("zwcad", Execute);
        }

        public void Terminate()
        {
            if (pipe != null) pipe.Dispose();
            if (ui != null) ui.Dispose();
        }

        private static Document Active()
        {
            var doc = App.DocumentManager.MdiActiveDocument;
            if (doc == null) throw new InvalidOperationException("ZWCAD에서 도면을 여십시오.");
            if (!doc.Editor.IsQuiescent)
                throw new InvalidOperationException("ZWCAD에서 진행 중인 명령을 먼저 마치십시오.");
            return doc;
        }

        private string Execute(string language, string code)
        {
            if (language != "csharp") throw new ArgumentException("ZWCAD에서는 C#을 선택하십시오.");
            try
            {
                // Compile on the serialized pipe worker. Never redirect work to another drawing.
                var doc = (Document)ui.Invoke(new Func<Document>(Active));
                var step = Compile(code);
                return (string)ui.Invoke(new Func<string>(() =>
                {
                    if (doc != Active()) throw new InvalidOperationException("작업 전에 활성 도면이 바뀌었습니다.");
                    return step(doc, change => Edit(doc, change));
                }));
            }
            catch (TargetInvocationException error)
            {
                throw new InvalidOperationException("ZWCAD 작업 오류: " + error.GetBaseException().Message);
            }
        }

        // ZWCAD 2023's Database.StartUndoRecord and Undo throw NotImplementedException.
        // Only an explicit Edit call opens an undo group. Read-only scripts need neither mark nor lock.
        private static void Edit(Document doc, Action<Transaction> change)
        {
            if (doc != Active() || doc.IsReadOnly)
                throw new InvalidOperationException("대상 도면이 바뀌었거나 읽기 전용입니다.");
            dynamic drawing = doc.ZcadDocument;
            drawing.StartUndoMark();
            try
            {
                using (doc.LockDocument())
                using (var tr = doc.Database.TransactionManager.StartTransaction())
                {
                    change(tr);
                    tr.Commit();
                }
            }
            finally { drawing.EndUndoMark(); }
        }

        private Step Compile(string code)
        {
            // Framework assemblies live until host exit. Reuse compiled steps without retaining source.
            string key;
            using (var hash = SHA256.Create())
                key = Convert.ToBase64String(hash.ComputeHash(Encoding.UTF8.GetBytes(code)));
            Step step;
            if (steps.TryGetValue(key, out step)) return step;

            var options = new CompilerParameters { GenerateInMemory = true };
            options.ReferencedAssemblies.AddRange(new[] {
                "System.dll", "System.Core.dll", "Microsoft.CSharp.dll",
                typeof(Document).Assembly.Location, typeof(Database).Assembly.Location
            });
            const string header = @"using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using ZwSoft.ZwCAD.ApplicationServices;
using ZwSoft.ZwCAD.DatabaseServices;
using ZwSoft.ZwCAD.Geometry;
public static class Script {
    public static string Run(Document doc, Action<Action<Transaction>> Edit) {
        var db = doc.Database;
        var ed = doc.Editor;
#line 1 ""step.cs""
";
            using (var provider = new CSharpCodeProvider())
            {
                var result = provider.CompileAssemblyFromSource(options, header + code + "\n}\n}");
                foreach (CompilerError error in result.Errors)
                    if (!error.IsWarning)
                        throw new ArgumentException("C# " + error.Line + "행 " + error.ErrorNumber + ": " + error.ErrorText);
                var method = result.CompiledAssembly.GetType("Script").GetMethod("Run");
                step = (Step)Delegate.CreateDelegate(typeof(Step), method);
                steps.Add(key, step);
                return step;
            }
        }
    }
}
