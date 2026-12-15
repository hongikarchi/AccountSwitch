// Linked into the Rhino and ZWCAD plug-ins. Keep compatible with Framework 4.8 / C# 5.
using System;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Runtime.Serialization;
using System.Runtime.Serialization.Json;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.Win32.SafeHandles;

namespace AccountSwitch
{
    internal sealed class ControlPipe : IDisposable
    {
        private const int RequestLimit = 8 * 1024 * 1024;
        private static readonly Encoding Utf8 = new UTF8Encoding(false, true);
        private readonly NamedPipeServerStream pipe;
        private readonly string record;
        private readonly Func<string, string, string> execute;
        private readonly CancellationTokenSource stop = new CancellationTokenSource();

        [StructLayout(LayoutKind.Sequential)]
        private struct SecurityAttributes
        {
            public int Length;
            public IntPtr Descriptor;
            public int InheritHandle;
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern SafePipeHandle CreateNamedPipe(
            string name, uint access, uint mode, int instances, int outputBuffer,
            int inputBuffer, int timeout, ref SecurityAttributes security);

        private static NamedPipeServerStream Open(string name)
        {
            const uint Duplex = 3, Overlapped = 0x40000000, FirstInstance = 0x80000, RejectRemote = 8;
            using (var identity = WindowsIdentity.GetCurrent())
            {
                var acl = new RawSecurityDescriptor("D:P(A;;GA;;;" + identity.User.Value + ")");
                var bytes = new byte[acl.BinaryLength];
                acl.GetBinaryForm(bytes, 0);
                var pin = GCHandle.Alloc(bytes, GCHandleType.Pinned);
                try
                {
                    var security = new SecurityAttributes {
                        Length = Marshal.SizeOf(typeof(SecurityAttributes)),
                        Descriptor = pin.AddrOfPinnedObject()
                    };
                    var handle = CreateNamedPipe(@"\\.\pipe\" + name, Duplex | FirstInstance | Overlapped,
                        RejectRemote, 1, 65536, 65536, 0, ref security);
                    if (handle.IsInvalid)
                        throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
                    return new NamedPipeServerStream(PipeDirection.InOut, true, false, handle);
                }
                finally { pin.Free(); }
            }
        }

        public ControlPipe(string program, Func<string, string, string> execute)
        {
            this.execute = execute;
            int pid = Process.GetCurrentProcess().Id;
            string id = program + "-" + pid;
            string name = "AccountSwitch-control-" + id;
            string root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "AccountSwitch", "control", "instances");
            Directory.CreateDirectory(root);
            record = Path.Combine(root, id + ".json");
            pipe = Open(name);
            try
            {
                File.WriteAllText(record, "{\"program\":\"" + program + "\",\"pid\":" + pid +
                    ",\"pipe\":\"" + name + "\",\"version\":1}", Utf8);
                Task.Run(new Func<Task>(Serve));
            }
            catch { pipe.Dispose(); throw; }
        }

        [DataContract]
        private sealed class Reply
        {
            [DataMember] public bool ok;
            [DataMember(EmitDefaultValue = false)] public string result;
            [DataMember(EmitDefaultValue = false)] public string error;
        }

        private async Task<byte[]> ReadBytes(int count, CancellationToken token)
        {
            var bytes = new byte[count];
            for (int pos = 0; pos < count;)
            {
                int read = await pipe.ReadAsync(bytes, pos, count - pos, token);
                if (read == 0) throw new EndOfStreamException();
                pos += read;
            }
            return bytes;
        }

        private async Task<Reply> RunRequest()
        {
            try
            {
                string request;
                using (var timeout = CancellationTokenSource.CreateLinkedTokenSource(stop.Token))
                {
                    timeout.CancelAfter(15000);
                    int count = BitConverter.ToInt32(await ReadBytes(4, timeout.Token), 0);
                    if (count <= 0 || count > RequestLimit)
                        throw new InvalidDataException("요청 크기는 1바이트에서 8MiB까지입니다.");
                    request = Utf8.GetString(await ReadBytes(count, timeout.Token));
                }
                int split = request.IndexOf('\n');
                if (split <= 0 || split == request.Length - 1)
                    throw new InvalidDataException("실행 언어와 코드를 확인하십시오.");
                stop.Token.ThrowIfCancellationRequested();
                string result = execute(request.Substring(0, split), request.Substring(split + 1));
                return new Reply { ok = true, result = result ?? "" };
            }
            catch (Exception ex)
            {
                return new Reply { error = "실행하지 못했습니다. " + ex.GetBaseException().Message };
            }
        }

        private async Task Serve()
        {
            while (!stop.IsCancellationRequested)
            {
                try
                {
                    await pipe.WaitForConnectionAsync(stop.Token);
                    var reply = await RunRequest();
                    using (var data = new MemoryStream())
                    using (var timeout = CancellationTokenSource.CreateLinkedTokenSource(stop.Token))
                    {
                        data.Position = 4;
                        new DataContractJsonSerializer(typeof(Reply)).WriteObject(data, reply);
                        byte[] frame = data.GetBuffer();
                        BitConverter.GetBytes((int)data.Length - 4).CopyTo(frame, 0);
                        timeout.CancelAfter(15000);
                        await pipe.WriteAsync(frame, 0, (int)data.Length, timeout.Token);
                        // Disconnect would discard unread bytes. The one-shot client closes after reading.
                        await pipe.ReadAsync(frame, 0, 1, timeout.Token);
                    }
                }
                catch (IOException) { }
                catch (OperationCanceledException) { }
                catch (ObjectDisposedException) { return; }
                finally
                {
                    if (!stop.IsCancellationRequested)
                    {
                        try { pipe.Disconnect(); }
                        catch (IOException) { }
                        catch (InvalidOperationException) { }
                    }
                }
            }
        }

        public void Dispose()
        {
            stop.Cancel();
            pipe.Dispose();
            try { File.Delete(record); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
    }
}
