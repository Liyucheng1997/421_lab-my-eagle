// MagpieUsb: reads photos and videos from an iPhone / iPad plugged in by cable, through Windows Portable Devices (WPD).
// It speaks Magpie Link v1 (docs/手机互联.md) on stdin/stdout, so Magpie treats it like a phone app:
// 4-byte big-endian JSON length, UTF-8 JSON, then `bytes` raw bytes when the JSON has them.
// The process serves one device session: it waits for an Apple device, serves it, and exits when it is unplugged.
// Built with the .NET Framework compiler that ships with Windows (C# 5): see scripts/build-usb.ps1.
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using IStream = System.Runtime.InteropServices.ComTypes.IStream;

namespace Magpie.Usb {

[StructLayout(LayoutKind.Sequential)]
struct PropertyKey {
    public Guid fmtid; public uint pid;
    public PropertyKey(Guid g, uint p) { fmtid = g; pid = p; }
}

[ComImport, Guid("a1567595-4c2f-4574-a6fa-ecef917b9a40"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IPortableDeviceManager {
    void GetDevices([In, Out, MarshalAs(UnmanagedType.LPArray)] IntPtr[] ids, ref uint count);
    void RefreshDeviceList();
    void GetDeviceFriendlyName([MarshalAs(UnmanagedType.LPWStr)] string id, [Out, MarshalAs(UnmanagedType.LPArray)] char[] name, ref uint count);
    void GetDeviceDescription([MarshalAs(UnmanagedType.LPWStr)] string id, [Out, MarshalAs(UnmanagedType.LPArray)] char[] name, ref uint count);
    void GetDeviceManufacturer([MarshalAs(UnmanagedType.LPWStr)] string id, [Out, MarshalAs(UnmanagedType.LPArray)] char[] name, ref uint count);
}

[ComImport, Guid("625e2df8-6392-4cf0-9ad1-3cfa5f17775c"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IPortableDevice {
    void Open([MarshalAs(UnmanagedType.LPWStr)] string id, IPortableDeviceValues clientInfo);
    void SendCommand(uint flags, IPortableDeviceValues parameters, out IPortableDeviceValues results);
    void Content(out IPortableDeviceContent content);
    void Capabilities(out IntPtr capabilities);
    void Cancel();
    void Close();
}

[ComImport, Guid("6a96ed84-7c73-4480-9938-bf5af477d426"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IPortableDeviceContent {
    void EnumObjects(uint flags, [MarshalAs(UnmanagedType.LPWStr)] string parent, IPortableDeviceValues filter, out IEnumPortableDeviceObjectIDs objects);
    void Properties(out IPortableDeviceProperties properties);
    void Transfer(out IPortableDeviceResources resources);
    void CreateObjectWithPropertiesOnly(IntPtr values, IntPtr objectId);
    void CreateObjectWithPropertiesAndData(IntPtr values, IntPtr stream, IntPtr bufferSize, IntPtr cookie);
    void Delete(uint options, IPortableDevicePropVariantCollection ids, IntPtr results);
}

[ComImport, Guid("10ece955-cf41-4728-bfa0-41eedf1bbf19"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IEnumPortableDeviceObjectIDs {
    [PreserveSig] int Next(uint count, [Out, MarshalAs(UnmanagedType.LPArray, SizeParamIndex = 0)] IntPtr[] ids, out uint fetched);
}

[ComImport, Guid("7f6d695c-03df-4439-a809-59266beee3a6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IPortableDeviceProperties {
    void GetSupportedProperties([MarshalAs(UnmanagedType.LPWStr)] string id, out IPortableDeviceKeyCollection keys);
    void GetPropertyAttributes([MarshalAs(UnmanagedType.LPWStr)] string id, ref PropertyKey key, out IPortableDeviceValues attributes);
    void GetValues([MarshalAs(UnmanagedType.LPWStr)] string id, IPortableDeviceKeyCollection keys, out IPortableDeviceValues values);
}

[ComImport, Guid("fd8878ac-d841-4d17-891c-e6829cdb6934"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IPortableDeviceResources {
    void GetSupportedResources([MarshalAs(UnmanagedType.LPWStr)] string id, out IPortableDeviceKeyCollection keys);
    void GetResourceAttributes([MarshalAs(UnmanagedType.LPWStr)] string id, ref PropertyKey key, out IPortableDeviceValues attributes);
    void GetStream([MarshalAs(UnmanagedType.LPWStr)] string id, ref PropertyKey key, uint mode, ref uint optimalBufferSize, out IStream stream);
}

[ComImport, Guid("6848f6f2-3155-4f86-b6f5-263eeeab3143"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IPortableDeviceValues {
    void GetCount(out uint count);
    void GetAt(uint index, ref PropertyKey key, IntPtr value);
    void SetValue(ref PropertyKey key, IntPtr value);
    void GetValue(ref PropertyKey key, IntPtr value);
    void SetStringValue(ref PropertyKey key, [MarshalAs(UnmanagedType.LPWStr)] string value);
    void GetStringValue(ref PropertyKey key, [MarshalAs(UnmanagedType.LPWStr)] out string value);
    void SetUnsignedIntegerValue(ref PropertyKey key, uint value);
    void GetUnsignedIntegerValue(ref PropertyKey key, out uint value);
    void SetSignedIntegerValue(ref PropertyKey key, int value);
    void GetSignedIntegerValue(ref PropertyKey key, out int value);
    void SetUnsignedLargeIntegerValue(ref PropertyKey key, ulong value);
    void GetUnsignedLargeIntegerValue(ref PropertyKey key, out ulong value);
    void SetSignedLargeIntegerValue(ref PropertyKey key, long value);
    void GetSignedLargeIntegerValue(ref PropertyKey key, out long value);
    void SetFloatValue(ref PropertyKey key, float value);
    void GetFloatValue(ref PropertyKey key, out float value);
    void SetErrorValue(ref PropertyKey key, int value);
    void GetErrorValue(ref PropertyKey key, out int value);
    void SetKeyValue(ref PropertyKey key, ref PropertyKey value);
    void GetKeyValue(ref PropertyKey key, out PropertyKey value);
    void SetBoolValue(ref PropertyKey key, int value);
    void GetBoolValue(ref PropertyKey key, out int value);
    void SetIUnknownValue(ref PropertyKey key, [MarshalAs(UnmanagedType.IUnknown)] object value);
    void GetIUnknownValue(ref PropertyKey key, [MarshalAs(UnmanagedType.IUnknown)] out object value);
    void SetGuidValue(ref PropertyKey key, ref Guid value);
    void GetGuidValue(ref PropertyKey key, out Guid value);
}

[ComImport, Guid("dada2357-e0ad-492e-98db-dd61c53ba353"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IPortableDeviceKeyCollection {
    void GetCount(out uint count);
    void GetAt(uint index, ref PropertyKey key);
    void Add(ref PropertyKey key);
}

[ComImport, Guid("89b2e422-4f1b-4316-bcef-a44afea83eb3"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IPortableDevicePropVariantCollection {
    void GetCount(out uint count);
    void GetAt(uint index, IntPtr value);
    void Add(IntPtr value);
}

[ComImport, Guid("0af10cec-2ecd-4b92-9581-34f6ae0637f3")] class PortableDeviceManager {}
[ComImport, Guid("f7c0039a-4762-488a-b4b3-760ef9a1ba9b")] class PortableDeviceFTM {}
[ComImport, Guid("0c15d503-d017-47ce-9016-7b3f978721cc")] class PortableDeviceValues {}
[ComImport, Guid("de2d022d-2480-43be-97f0-d1fa2cf98f4f")] class PortableDeviceKeyCollection {}
[ComImport, Guid("08a99e2f-6d6d-4b80-af5a-baf2bcbe4cb9")] class PortableDevicePropVariantCollection {}

class Photo {
    public string Id, Name, Album, Live;
    public long Size, LiveSize;
    public DateTime Date;
}

class Program {
    static void Trace(string t) { if (Environment.GetEnvironmentVariable("MAGPIE_USB_TRACE") != null) Console.Error.WriteLine(t); }
    static readonly Guid Obj = new Guid("EF6B490D-5CD8-437A-AFFC-DA8B60EE4A3C");
    static PropertyKey ObjectName = new PropertyKey(Obj, 4);
    static PropertyKey ContentType = new PropertyKey(Obj, 7);
    static PropertyKey ObjectSize = new PropertyKey(Obj, 11);
    static PropertyKey FileName = new PropertyKey(Obj, 12);
    static PropertyKey DateCreated = new PropertyKey(Obj, 18);
    static PropertyKey ResourceDefault = new PropertyKey(new Guid("E81E79BE-34F0-41BF-B53F-F1A06AE87842"), 0);
    static PropertyKey ResourceThumbnail = new PropertyKey(new Guid("C7C407BA-98FA-46B5-9960-23FEC124CFDE"), 0);
    static readonly Guid Client = new Guid("204D9F0C-2292-4080-9F42-40664E70F859");
    static readonly Guid Folder = new Guid("27E2E392-A111-48E0-AB0C-E17705A05F85");
    static readonly Guid Functional = new Guid("99ED0160-17FF-4C44-9D98-1D7A6F941921");
    static readonly string[] Images = { ".heic", ".heif", ".jpg", ".jpeg", ".png", ".gif", ".webp", ".dng", ".tif", ".tiff", ".bmp", ".avif" };
    static readonly string[] Videos = { ".mov", ".mp4", ".m4v" };
    const long LiveMax = 128L << 20; // a MOV bigger than this is a video of its own, not a Live Photo's

    static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
    static readonly Stream Out = Console.OpenStandardOutput();
    static readonly object Writing = new object();
    static readonly Queue<Dictionary<string, object>> Work = new Queue<Dictionary<string, object>>();

    static IPortableDeviceManager manager;
    static IPortableDevice device;
    static IPortableDeviceContent content;
    static IPortableDeviceProperties properties;
    static IPortableDeviceResources resources;
    static string deviceId;
    static Dictionary<string, Photo> photos = new Dictionary<string, Photo>();

    static void Send(Dictionary<string, object> m, byte[] data) {
        if (data != null) m["bytes"] = data.Length;
        byte[] json = Encoding.UTF8.GetBytes(Json.Serialize(m));
        byte[] head = { (byte)(json.Length >> 24), (byte)(json.Length >> 16), (byte)(json.Length >> 8), (byte)json.Length };
        lock (Writing) {
            Out.Write(head, 0, 4);
            Out.Write(json, 0, json.Length);
            if (data != null) Out.Write(data, 0, data.Length);
            Out.Flush();
        }
    }
    static Dictionary<string, object> Msg(params object[] kv) {
        var m = new Dictionary<string, object>();
        for (int i = 0; i < kv.Length; i += 2) m[(string)kv[i]] = kv[i + 1];
        return m;
    }

    // ---------- WPD helpers ----------
    static string Text(Func<char[], uint, uint> call) {
        uint n = 0;
        try { n = call(null, 0); } catch { return ""; }
        if (n == 0) return "";
        var buf = new char[n];
        try { call(buf, n); } catch { return ""; }
        return new string(buf).TrimEnd('\0');
    }
    static string[] Devices() {
        manager.RefreshDeviceList();
        uint n = 0;
        manager.GetDevices(null, ref n);
        if (n == 0) return new string[0];
        var ptrs = new IntPtr[n];
        manager.GetDevices(ptrs, ref n);
        var ids = new string[n];
        for (int i = 0; i < n; i++) { ids[i] = Marshal.PtrToStringUni(ptrs[i]); Marshal.FreeCoTaskMem(ptrs[i]); }
        return ids;
    }
    static List<string> Children(string parent) {
        var list = new List<string>();
        IEnumPortableDeviceObjectIDs e;
        content.EnumObjects(0, parent, null, out e);
        var ptrs = new IntPtr[64];
        while (true) {
            uint got;
            int hr = e.Next((uint)ptrs.Length, ptrs, out got);
            for (int i = 0; i < got; i++) { list.Add(Marshal.PtrToStringUni(ptrs[i])); Marshal.FreeCoTaskMem(ptrs[i]); }
            if (hr != 0 || got == 0) break;
        }
        Marshal.ReleaseComObject(e);
        return list;
    }
    static IPortableDeviceKeyCollection Keys(params PropertyKey[] keys) {
        var c = (IPortableDeviceKeyCollection)new PortableDeviceKeyCollection();
        for (int i = 0; i < keys.Length; i++) c.Add(ref keys[i]);
        return c;
    }
    static IPortableDeviceKeyCollection wanted;
    static IPortableDeviceValues Values(string id) {
        if (wanted == null) wanted = Keys(ObjectName, ContentType, ObjectSize, FileName, DateCreated);
        IPortableDeviceValues v;
        properties.GetValues(id, wanted, out v);
        return v;
    }
    static string Str(IPortableDeviceValues v, PropertyKey key) {
        try { string s; v.GetStringValue(ref key, out s); return s; } catch { return null; }
    }
    static long Long(IPortableDeviceValues v, PropertyKey key) {
        try { ulong n; v.GetUnsignedLargeIntegerValue(ref key, out n); return (long)n; } catch { return -1; }
    }
    static Guid Kind(IPortableDeviceValues v) {
        try { Guid g; var key = ContentType; v.GetGuidValue(ref key, out g); return g; } catch { return Guid.Empty; }
    }
    [DllImport("ole32.dll")] static extern int PropVariantClear(IntPtr pv);
    static DateTime Date(IPortableDeviceValues v) {
        IntPtr pv = Marshal.AllocCoTaskMem(24);
        try {
            for (int i = 0; i < 24; i++) Marshal.WriteByte(pv, i, 0);
            var key = DateCreated;
            v.GetValue(ref key, pv);
            DateTime d = DateTime.MinValue;
            if (Marshal.ReadInt16(pv) == 7) d = DateTime.FromOADate(BitConverter.Int64BitsToDouble(Marshal.ReadInt64(pv, 8)));
            PropVariantClear(pv);
            return d;
        } catch { return DateTime.MinValue; }
        finally { Marshal.FreeCoTaskMem(pv); }
    }
    static byte[] Read(string id, PropertyKey key, long limit) {
        uint optimal = 0;
        IStream s;
        resources.GetStream(id, ref key, 0, ref optimal, out s);
        try {
            var mem = new MemoryStream();
            var buf = new byte[Math.Max(optimal, 262144u)];
            IntPtr got = Marshal.AllocCoTaskMem(4);
            try {
                while (true) {
                    s.Read(buf, buf.Length, got);
                    int n = Marshal.ReadInt32(got);
                    if (n <= 0) break;
                    mem.Write(buf, 0, n);
                    if (mem.Length > limit) throw new IOException("文件超出大小限制");
                }
            } finally { Marshal.FreeCoTaskMem(got); }
            return mem.ToArray();
        } finally { Marshal.ReleaseComObject(s); }
    }
    // Copies an object straight to disk, so a video of several GB never sits in memory. Returns its SHA-256.
    // `target` null: only hash it.
    static string Copy(string id, string target, long size, int req) {
        if (Cancelled(req)) throw new IOException("已取消");
        uint optimal = 0;
        IStream s;
        var key = ResourceDefault;
        resources.GetStream(id, ref key, 0, ref optimal, out s);
        IntPtr got = Marshal.AllocCoTaskMem(4);
        try {
            using (var sha = SHA256.Create())
            using (Stream file = target == null ? Stream.Null : new FileStream(target, FileMode.Create, FileAccess.Write)) {
                var buf = new byte[Math.Max(optimal, 1048576u)];
                long done = 0;
                while (true) {
                    if (Cancelled(req)) throw new IOException("已取消");
                    s.Read(buf, buf.Length, got);
                    int n = Marshal.ReadInt32(got);
                    if (n <= 0) break;
                    file.Write(buf, 0, n);
                    sha.TransformBlock(buf, 0, n, null, 0);
                    done += n;
                    Progress(req, done);
                }
                sha.TransformFinalBlock(buf, 0, 0);
                if (done != size) throw new IOException("读取的文件大小不一致，请重试");
                return BitConverter.ToString(sha.Hash).Replace("-", "").ToLowerInvariant();
            }
        } finally { Marshal.FreeCoTaskMem(got); Marshal.ReleaseComObject(s); }
    }
    static readonly HashSet<int> cancelled = new HashSet<int>(); // request numbers, added by the reader thread
    static bool Cancelled(int req) { lock (cancelled) return cancelled.Contains(req); }
    static long lastProgress;
    // Tells Magpie we are still at it, so a long read does not count as a timeout.
    static void Progress(int req, long done) {
        if (Clock.ElapsedMilliseconds - lastProgress < 250) return;
        lastProgress = Clock.ElapsedMilliseconds;
        Send(Msg("op", "progress", "req", req, "done", done), null);
    }
    static string Sha(byte[] data) {
        using (var sha = SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(data)).Replace("-", "").ToLowerInvariant();
    }

    // ---------- device session ----------
    // What the device told us about each object, kept on disk per device: asking costs ~0.05 s per object
    // on an iPhone / iPad, so a library of a thousand photos takes most of a minute to read from scratch.
    // The device numbers its objects afresh on every connection (o1B1F becomes o22DD, all shifted by the
    // same amount), so remembered entries are matched folder by folder: same shift, same number of children,
    // same parents, and the last child asked again must agree. Anything else in that folder is read again.
    // Remembered entries are checked once more (name and size) before an original is read or deleted.
    class Entry { public bool Folder; public string Name; public long Size; public long Ticks; public string Parent; }
    static Dictionary<string, Entry> known = new Dictionary<string, Entry>();  // this connection's ids
    static Dictionary<string, Entry> disk = new Dictionary<string, Entry>();   // an earlier connection's ids
    static Dictionary<string, List<string>> diskKids = new Dictionary<string, List<string>>();
    static Dictionary<string, Entry> seen;
    static string cacheDir, cacheFile;
    static long shift; static bool shifted;

    static void LoadCache() {
        known = new Dictionary<string, Entry>();
        disk = new Dictionary<string, Entry>();
        diskKids = new Dictionary<string, List<string>>();
        shifted = false;
        if (cacheDir == null) return;
        cacheFile = Path.Combine(cacheDir, "usb-" + Sha(Encoding.UTF8.GetBytes(deviceId)).Substring(0, 16) + ".tsv");
        try {
            foreach (var line in File.ReadAllLines(cacheFile, Encoding.UTF8)) {
                var f = line.Split('\t');
                if (f.Length != 6) continue;
                disk[f[0]] = new Entry { Folder = f[1] == "d", Name = f[2], Size = long.Parse(f[3]), Ticks = long.Parse(f[4]), Parent = f[5] };
                List<string> list;
                if (!diskKids.TryGetValue(f[5], out list)) diskKids[f[5]] = list = new List<string>();
                list.Add(f[0]);
            }
        } catch {}
        Trace("cache " + disk.Count);
    }
    static void SaveCache() {
        if (cacheFile == null || seen == null) return;
        try {
            Directory.CreateDirectory(cacheDir);
            var sb = new StringBuilder();
            foreach (var kv in seen)
                if (kv.Value.Name.IndexOf('\t') < 0 && kv.Value.Name.IndexOf('\n') < 0)
                    sb.Append(kv.Key).Append('\t').Append(kv.Value.Folder ? "d" : "f").Append('\t').Append(kv.Value.Name)
                      .Append('\t').Append(kv.Value.Size).Append('\t').Append(kv.Value.Ticks).Append('\t').Append(kv.Value.Parent).Append('\n');
            File.WriteAllText(cacheFile + ".tmp", sb.ToString(), new UTF8Encoding(false));
            if (File.Exists(cacheFile)) File.Delete(cacheFile);
            File.Move(cacheFile + ".tmp", cacheFile);
        } catch {}
    }
    static int asked;
    static Entry Ask(string id) {
        asked++;
        var v = Values(id);
        try {
            Guid kind = Kind(v);
            return new Entry { Folder = kind == Folder || kind == Functional, Name = Str(v, FileName) ?? Str(v, ObjectName) ?? id,
                Size = Long(v, ObjectSize), Ticks = Date(v).Ticks };
        } finally { Marshal.ReleaseComObject(v); }
    }
    static bool Same(Entry a, Entry b) { return a.Folder == b.Folder && a.Name == b.Name && a.Size == b.Size; }
    // Object ids look like o22DD: "o" and a hexadecimal handle.
    static long Handle(string id) {
        long n;
        return id.Length > 1 && id[0] == 'o' && long.TryParse(id.Substring(1), System.Globalization.NumberStyles.HexNumber, null, out n) ? n : -1;
    }
    static string Move(string id, long by) {
        long n = Handle(id);
        return n < 0 ? id : "o" + (n - by).ToString("X");
    }
    // Earlier-connection entries for a folder's children, if they line up under this shift.
    static Entry[] Match(string parent, List<string> kids, long by) {
        List<string> old;
        string oldParent = Move(parent, by);
        if (Handle(parent) < 0) // a storage (s1000B): its id changes too; take the earlier one with as many children
            foreach (var kv in diskKids) if (Handle(kv.Key) < 0 && kv.Value.Count == kids.Count) { oldParent = kv.Key; break; }
        if (!diskKids.TryGetValue(oldParent, out old) || old.Count != kids.Count || kids.Count == 0) return null;
        var found = new Entry[kids.Count];
        for (int i = 0; i < kids.Count; i++) {
            Entry e;
            if (Handle(kids[i]) < 0 || !disk.TryGetValue(Move(kids[i], by), out e) || e.Parent != oldParent) return null;
            found[i] = e;
        }
        var last = Ask(kids[kids.Count - 1]);
        known[kids[kids.Count - 1]] = last;
        return Same(last, found[kids.Count - 1]) ? found : null;
    }
    // The shift that turns this folder's id into the id it had before, found by its name.
    static bool Learn(string id) {
        if (Handle(id) < 0) return false;
        Entry now;
        if (!known.TryGetValue(id, out now)) known[id] = now = Ask(id);
        foreach (var kv in disk)
            if (kv.Value.Folder && kv.Value.Name == now.Name && Handle(kv.Key) >= 0) {
                shift = Handle(id) - Handle(kv.Key);
                shifted = true;
                return true;
            }
        return false;
    }
    // This connection's entries for a folder's children: remembered when they line up, else asked one by one.
    static Entry[] Describe(string parent, List<string> kids) {
        var result = new Entry[kids.Count];
        bool all = true;
        for (int i = 0; i < kids.Count && all; i++) all = known.TryGetValue(kids[i], out result[i]);
        if (all) return result;
        if (disk.Count > 0 && kids.Count > 0) {
            if (!shifted) Learn(Handle(parent) >= 0 ? parent : kids[0]);
            var found = shifted ? Match(parent, kids, shift) : null;
            if (found == null && Handle(parent) >= 0) {
                long before = shift;
                if (Learn(parent) && shift != before) found = Match(parent, kids, shift);
            }
            if (found != null) {
                for (int i = 0; i < kids.Count; i++) {
                    var e = found[i];
                    known[kids[i]] = result[i] = new Entry { Folder = e.Folder, Name = e.Name, Size = e.Size, Ticks = e.Ticks };
                }
                return result;
            }
        }
        for (int i = 0; i < kids.Count; i++)
            if (!known.TryGetValue(kids[i], out result[i])) known[kids[i]] = result[i] = Ask(kids[i]);
        return result;
    }

    static bool Open() {
        foreach (var id in Devices()) {
            string maker = Text((b, n) => { manager.GetDeviceManufacturer(id, b, ref n); return n; });
            if (maker.IndexOf("Apple", StringComparison.OrdinalIgnoreCase) < 0) continue;
            var info = (IPortableDeviceValues)new PortableDeviceValues();
            var name = new PropertyKey(Client, 2);
            info.SetStringValue(ref name, "Magpie");
            var major = new PropertyKey(Client, 3);
            info.SetUnsignedIntegerValue(ref major, 1);
            var dev = (IPortableDevice)new PortableDeviceFTM();
            try { dev.Open(id, info); } catch (Exception e) { Trace("open failed " + e.Message); continue; }
            device = dev;
            deviceId = id;
            device.Content(out content);
            content.Properties(out properties);
            content.Transfer(out resources);
            LoadCache();
            string friendly = Text((b, n) => { manager.GetDeviceFriendlyName(id, b, ref n); return n; });
            Send(Msg("op", "hello", "v", 1, "platform", "ios", "name", friendly.Length > 0 ? friendly : "iPhone / iPad",
                "trash", true, "permanent", true, "usb", true), null);
            return true;
        }
        return false;
    }
    static List<string> Storages() {
        var list = new List<string>();
        foreach (var id in Children("DEVICE")) if (Ask(id).Folder) list.Add(id);
        return list;
    }
    // Before "Trust" is tapped, or while locked, the device shows an empty storage.
    static bool Ready() {
        foreach (var s in Storages()) if (Children(s).Count > 0) return true;
        return false;
    }
    static string Album(string folder, DateTime date) {
        // iOS names its folders like 202602__ (year + month); show them as 2026 年 2 月.
        if (folder != null && folder.Length >= 6 && char.IsDigit(folder[0])) {
            int y, m;
            if (int.TryParse(folder.Substring(0, 4), out y) && int.TryParse(folder.Substring(4, 2), out m) && m >= 1 && m <= 12)
                return y + " 年 " + m + " 月";
        }
        if (date != DateTime.MinValue) return date.Year + " 年 " + date.Month + " 月";
        return string.IsNullOrEmpty(folder) ? "其他" : folder;
    }

    // The device reports the wall-clock time a photo was taken, without a zone: read it as this computer's local time.
    static long Millis(DateTime date) {
        if (date.Year < 1980) return 0;
        return (DateTime.SpecifyKind(date, DateTimeKind.Local).ToUniversalTime().Ticks - 621355968000000000L) / 10000;
    }

    static bool ready;
    static Dictionary<string, Photo> listing; // filled folder by folder while a list is running
    static int sent;
    // One folder's photos (Live Photo MOVs attached), newest first, sent as soon as the folder is read.
    static void SendFolder(string folder, List<string> files, Dictionary<string, Entry> info) {
        var found = new List<Photo>();
        var clips = new List<Photo>();
        var videos = new Dictionary<string, Photo>();
        foreach (var id in files) {
            var e = info[id];
            string ext = Path.GetExtension(e.Name).ToLowerInvariant();
            var p = new Photo { Id = id, Name = e.Name, Size = e.Size, Date = new DateTime(e.Ticks) };
            p.Album = Album(folder, p.Date);
            if (p.Size > 0 && Array.IndexOf(Videos, ext) >= 0) {
                clips.Add(p);
                if (ext == ".mov" && p.Size <= LiveMax) videos[Path.GetFileNameWithoutExtension(e.Name).ToLowerInvariant()] = p;
            } else if (Array.IndexOf(Images, ext) >= 0 && p.Size > 0) found.Add(p);
        }
        foreach (var p in found) {
            Photo mov;
            if (videos.TryGetValue(Path.GetFileNameWithoutExtension(p.Name).ToLowerInvariant(), out mov)) {
                p.Live = mov.Id; p.LiveSize = mov.Size;
                clips.Remove(mov);
            }
        }
        found.AddRange(clips); // what is left is a video of its own
        found.Sort((a, b) => b.Date != a.Date ? b.Date.CompareTo(a.Date) : string.CompareOrdinal(b.Name, a.Name));
        var page = new List<object>();
        foreach (var p in found) {
            string key = p.Id + "/" + p.Size;
            listing[key] = p;
            var item = Msg("id", key, "name", p.Name, "size", p.Size, "album", p.Album);
            if (p.Live != null) item["live"] = p.LiveSize;
            long time = Millis(p.Date);
            if (time > 0) item["time"] = time;
            page.Add(item);
            if (page.Count == 300) { Send(Msg("op", "page", "items", page), null); page = new List<object>(); }
        }
        if (page.Count > 0) Send(Msg("op", "page", "items", page), null);
        sent += found.Count;
        Serve(); // thumbnails asked for while we list
    }
    static void Walk(string parent, string folder) {
        var kids = Children(parent);
        var entries = Describe(parent, kids);
        Trace(Clock.ElapsedMilliseconds + "ms " + (folder ?? parent) + ": " + kids.Count);
        var files = new List<string>();
        var info = new Dictionary<string, Entry>();
        var folders = new List<KeyValuePair<string, string>>();
        for (int i = 0; i < kids.Count; i++) {
            var e = entries[i];
            e.Parent = parent;
            seen[kids[i]] = e;
            info[kids[i]] = e;
            if (e.Folder) folders.Add(new KeyValuePair<string, string>(kids[i], e.Name));
            else files.Add(kids[i]);
        }
        if (files.Count > 0) SendFolder(folder, files, info);
        folders.Sort((a, b) => string.CompareOrdinal(b.Value, a.Value)); // 202602__ before 202312__: newest first
        foreach (var f in folders) Walk(f.Key, f.Value);
    }
    static readonly System.Diagnostics.Stopwatch Clock = System.Diagnostics.Stopwatch.StartNew();
    static void List() {
        Trace(Clock.ElapsedMilliseconds + "ms list");
        var storages = Storages();
        ready = false;
        foreach (var s in storages) if (Children(s).Count > 0) ready = true;
        if (!ready) {
            Send(Msg("op", "error", "error", "读不到照片：请解锁 iPhone / iPad，并在弹窗中点「信任」。点好后会自动读取。"), null);
            return;
        }
        listing = new Dictionary<string, Photo>();
        seen = new Dictionary<string, Entry>();
        sent = 0;
        Send(Msg("op", "begin", "limited", false), null);
        foreach (var s in storages) Walk(s, null);
        photos = listing;
        listing = null;
        Send(Msg("op", "end"), null);
        Trace(Clock.ElapsedMilliseconds + "ms listed " + photos.Count + ", asked the device " + asked + " times");
        SaveCache();
        seen = null;
    }
    // Handle queued requests other than another listing (previews while a slow first listing runs).
    static void Serve() {
        while (true) {
            Dictionary<string, object> m = null;
            lock (Work) { if (Work.Count > 0 && (Work.Peek()["op"] as string) != "list") m = Work.Dequeue(); }
            if (m == null) return;
            Handle(m);
        }
    }
    static Photo Lookup(string key, bool verify) {
        Photo p;
        if (key == null || !(photos.TryGetValue(key, out p) || (listing != null && listing.TryGetValue(key, out p))))
            throw new IOException("照片已变动，请刷新");
        if (verify) {
            var now = Ask(p.Id);
            if (now.Size != p.Size || now.Name != p.Name) { known.Remove(p.Id); throw new IOException("照片已变动，请刷新"); }
            if (p.Live != null) {
                if (Ask(p.Live).Size != p.LiveSize) { known.Remove(p.Live); throw new IOException("实况视频已变动，请刷新"); }
            }
        }
        return p;
    }
    // The device session is gone (unplugged, re-trusted, reset): start over in a fresh process.
    static bool Broken(Exception e) {
        int hr = e is COMException ? ((COMException)e).ErrorCode : e.HResult;
        return hr == unchecked((int)0x800703E3) || hr == unchecked((int)0x8007048F) || hr == unchecked((int)0x80070015)
            || hr == unchecked((int)0x800700AA) || hr == unchecked((int)0x8007001F) || hr == unchecked((int)0x80042009);
    }
    static void Handle(Dictionary<string, object> m) {
        string op = m.ContainsKey("op") ? m["op"] as string : null;
        int req = m.ContainsKey("req") ? Convert.ToInt32(m["req"]) : 0;
        try {
            switch (op) {
                case "welcome": break;
                case "list": List(); break;
                case "thumb":
                case "preview": {
                    var p = Lookup(m["id"] as string, false);
                    Send(Msg("req", req), Read(p.Id, ResourceThumbnail, 8 << 20));
                    break;
                }
                case "original": {
                    var p = Lookup(m["id"] as string, true);
                    string which = m.ContainsKey("part") ? m["part"] as string : null;
                    string id = which == "live" ? p.Live : p.Id;
                    if (id == null) throw new IOException("这张照片没有实况视频");
                    byte[] data = Read(id, ResourceDefault, 512L << 20);
                    if (data.Length != (which == "live" ? p.LiveSize : p.Size)) throw new IOException("读取的文件大小不一致，请重试");
                    Send(Msg("req", req, "sha256", Sha(data)), data);
                    break;
                }
                case "save": { // the original written to a file by us: both ends are on this computer
                    var p = Lookup(m["id"] as string, true);
                    Send(Msg("req", req, "sha256", Copy(p.Id, m["path"] as string, p.Size, req)), null);
                    break;
                }
                case "trash": Trash(req, m["items"] as System.Collections.ArrayList); break;
                default: throw new IOException("不支持此操作");
            }
        } catch (Exception e) {
            Trace("error " + op + ": " + e);
            if (op == "list") listing = null;
            if (Broken(e)) { if (op == "list") SaveCache(); Environment.Exit(3); }
            string text = e is IOException ? e.Message : "读取设备失败：" + e.Message;
            Send(req == 0 ? Msg("op", "error", "error", text) : Msg("op", "reply", "req", req, "error", text), null);
        }
    }
    // Re-checks every photo (size, and the original's SHA-256 when the computer kept a copy) before deleting anything.
    static void Trash(int req, System.Collections.ArrayList items) {
        if (items == null || items.Count < 1 || items.Count > 1000) throw new IOException("无效的照片数量");
        var ids = new List<string>();
        foreach (Dictionary<string, object> r in items) {
            var p = Lookup(r["id"] as string, true);
            Progress(req, 0);
            if (r.ContainsKey("sha256") && Copy(p.Id, null, p.Size, req) != (string)r["sha256"])
                throw new IOException("原图已变化，已取消删除");
            ids.Add(p.Id);
            if (p.Live != null && !ids.Contains(p.Live)) ids.Add(p.Live);
        }
        var c = (IPortableDevicePropVariantCollection)new PortableDevicePropVariantCollection();
        IntPtr pv = Marshal.AllocCoTaskMem(24);
        try {
            foreach (var id in ids) {
                for (int i = 0; i < 24; i++) Marshal.WriteByte(pv, i, 0);
                IntPtr s = Marshal.StringToCoTaskMemUni(id);
                Marshal.WriteInt16(pv, 31); // VT_LPWSTR
                Marshal.WriteIntPtr(pv, 8, s);
                try { c.Add(pv); } finally { Marshal.FreeCoTaskMem(s); }
            }
        } finally { Marshal.FreeCoTaskMem(pv); }
        foreach (var id in ids) known.Remove(id);
        try { content.Delete(0, c, IntPtr.Zero); }
        catch (Exception e) {
            int left = 0;
            foreach (var id in ids) if (Exists(id)) left++;
            if (left == ids.Count) throw new IOException("设备拒绝删除：" + e.Message);
            Send(Msg("op", "reply", "req", req, "trashed", false,
                "error", "只删除了部分文件（" + (ids.Count - left) + " / " + ids.Count + "），请刷新后核对"), null);
            return;
        }
        Send(Msg("op", "reply", "req", req, "trashed", true), null);
    }
    static bool Exists(string id) {
        try { var v = Values(id); Marshal.ReleaseComObject(v); return true; } catch { return false; }
    }

    // ---------- threads ----------
    static void Reader() {
        var input = Console.OpenStandardInput();
        var head = new byte[4];
        try {
            while (true) {
                if (!Fill(input, head)) break;
                int n = (head[0] << 24) | (head[1] << 16) | (head[2] << 8) | head[3];
                if (n <= 0 || n > (1 << 20)) break;
                var body = new byte[n];
                if (!Fill(input, body)) break;
                var m = Json.Deserialize<Dictionary<string, object>>(Encoding.UTF8.GetString(body));
                if ((m["op"] as string) == "ping") { Send(Msg("op", "pong"), null); continue; }
                if ((m["op"] as string) == "cancel") { lock (cancelled) cancelled.Add(Convert.ToInt32(m["req"])); continue; }
                lock (Work) { Work.Enqueue(m); Monitor.Pulse(Work); }
            }
        } catch {}
        Environment.Exit(0); // Magpie went away
    }
    static bool Fill(Stream s, byte[] buf) {
        for (int at = 0; at < buf.Length;) {
            int n = s.Read(buf, at, buf.Length - at);
            if (n <= 0) return false;
            at += n;
        }
        return true;
    }

    [MTAThread]
    static int Main(string[] args) {
        cacheDir = args.Length > 0 ? args[0] : null;
        new Thread(Reader) { IsBackground = true }.Start(); // first, so closing Magpie also ends the wait below
        manager = (IPortableDeviceManager)new PortableDeviceManager();
        while (!Open()) Thread.Sleep(2000);
        ready = true;
        int idle = 0;
        while (true) {
            Dictionary<string, object> m = null;
            lock (Work) {
                if (Work.Count == 0) Monitor.Wait(Work, 1000);
                if (Work.Count > 0) m = Work.Dequeue();
            }
            if (m != null) { Handle(m); idle = 0; continue; }
            if (++idle % 3 != 0) continue;
            // Every ~3 s while idle: unplugged ends the session; once "Trust" is tapped or the device unlocked, list again.
            try {
                if (Array.IndexOf(Devices(), deviceId) < 0) return 0;
                if (!ready && Ready()) { ready = true; Send(Msg("op", "changed"), null); }
            } catch (Exception e) { if (Broken(e)) return 3; }
        }
    }
}
}
