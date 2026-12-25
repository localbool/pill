// pill-vm-darwin: runs one Linux microVM with Virtualization.framework for pill-node.
//
//   pill-vm-darwin probe   prints {"available":bool,"reason":string|null} and exits 0
//   pill-vm-darwin serve   framed JSON-RPC on stdin/stdout, one VM per process
//
// Frames are 4 bytes of big-endian length followed by a UTF-8 JSON object.
// stdout carries frames only; every log line goes to stderr.
// The contract is in pill/docs/microvm.md, "pill-vm-darwin (macOS helper)".

import Darwin
import Foundation
import Security
import Virtualization

// MARK: - Logging and framing

func log(_ message: String) {
    FileHandle.standardError.write(Data("pill-vm-darwin: \(message)\n".utf8))
}

struct HelperError: Error, CustomStringConvertible {
    let description: String
    init(_ description: String) { self.description = description }
}

func describe(_ error: Error) -> String {
    if let helper = error as? HelperError { return helper.description }
    return (error as NSError).localizedDescription
}

let stdoutLock = NSLock()

/// Writes one frame to stdout. A broken stdout means pill-node is gone, so the
/// process exits (the framework tears the VM down with it).
func writeFrame(_ object: [String: Any]) {
    let body: Data
    do {
        body = try JSONSerialization.data(withJSONObject: object, options: [.withoutEscapingSlashes])
    } catch {
        log("could not encode a frame: \(error)")
        return
    }
    var frame = Data(capacity: 4 + body.count)
    let length = UInt32(body.count)
    frame.append(contentsOf: [UInt8(length >> 24 & 0xff), UInt8(length >> 16 & 0xff),
                              UInt8(length >> 8 & 0xff), UInt8(length & 0xff)])
    frame.append(body)
    stdoutLock.lock()
    defer { stdoutLock.unlock() }
    let ok = frame.withUnsafeBytes { raw -> Bool in
        writeAll(1, raw.baseAddress!, raw.count)
    }
    if !ok {
        log("stdout is closed, exiting")
        exit(1)
    }
}

/// Writes every byte or returns false.
func writeAll(_ fd: Int32, _ pointer: UnsafeRawPointer, _ count: Int) -> Bool {
    var offset = 0
    while offset < count {
        let n = write(fd, pointer + offset, count - offset)
        if n < 0 {
            if errno == EINTR { continue }
            return false
        }
        offset += n
    }
    return true
}

/// Reads exactly `count` bytes; nil on end of file or error.
func readExactly(_ fd: Int32, _ count: Int) -> Data? {
    var data = Data(count: count)
    var offset = 0
    let ok = data.withUnsafeMutableBytes { raw -> Bool in
        while offset < count {
            let n = read(fd, raw.baseAddress! + offset, count - offset)
            if n < 0 {
                if errno == EINTR { continue }
                return false
            }
            if n == 0 { return false }
            offset += n
        }
        return true
    }
    return ok ? data : nil
}

// MARK: - Probe

let virtualizationEntitlement = "com.apple.security.virtualization"

func hasVirtualizationEntitlement() -> Bool {
    guard let task = SecTaskCreateFromSelf(nil) else { return false }
    let value = SecTaskCopyValueForEntitlement(task, virtualizationEntitlement as CFString, nil)
    return (value as? Bool) == true
}

/// nil when this Mac can run the VM, else a short reason.
func unavailableReason() -> String? {
    guard #available(macOS 13, *) else { return "macOS 13 or later is needed" }
    guard VZVirtualMachine.isSupported else { return "this Mac cannot run virtual machines" }
    guard hasVirtualizationEntitlement() else {
        return "the helper is not signed with the virtualization entitlement"
    }
    return nil
}

func runProbe() -> Never {
    let reason = unavailableReason()
    let object: [String: Any] = ["available": reason == nil, "reason": reason ?? NSNull()]
    let data = (try? JSONSerialization.data(withJSONObject: object,
                                            options: [.withoutEscapingSlashes, .sortedKeys])) ?? Data()
    FileHandle.standardOutput.write(data + Data("\n".utf8))
    exit(0)
}

// MARK: - Parameters

func string(_ params: [String: Any], _ key: String) throws -> String {
    guard let value = params[key] as? String, !value.isEmpty else {
        throw HelperError("missing parameter \"\(key)\"")
    }
    return value
}

func optionalString(_ params: [String: Any], _ key: String) -> String? {
    guard let value = params[key] as? String, !value.isEmpty else { return nil }
    return value
}

func unsigned(_ params: [String: Any], _ key: String) throws -> UInt64 {
    guard let number = params[key] as? NSNumber, number.doubleValue >= 0 else {
        throw HelperError("missing or negative number \"\(key)\"")
    }
    return number.uint64Value
}

func existingFile(_ path: String, _ what: String) throws -> URL {
    var isDirectory: ObjCBool = false
    guard FileManager.default.fileExists(atPath: path, isDirectory: &isDirectory), !isDirectory.boolValue else {
        throw HelperError("\(what) not found: \(path)")
    }
    return URL(fileURLWithPath: path)
}

/// Throws unless `url` is a Linux x86 bzImage: the boot header's magic
/// "HdrS" at 0x202 (Documentation/arch/x86/boot.rst). An ELF vmlinux has none.
func requireBzImage(_ url: URL) throws {
    let handle = try FileHandle(forReadingFrom: url)
    defer { try? handle.close() }
    let head = try handle.read(upToCount: 0x206) ?? Data()
    if head.count == 0x206, head.subdata(in: 0x202..<0x206) == Data("HdrS".utf8) { return }
    if head.starts(with: [0x7f, 0x45, 0x4c, 0x46]) {
        throw HelperError("kernel is an ELF vmlinux; an Intel Mac boots a bzImage: \(url.path)")
    }
    throw HelperError("kernel is not a Linux bzImage: \(url.path)")
}

/// Where a saved state lives. `path` may name a file, or a directory (existing,
/// or ending in "/"), in which case the state goes inside it. The platform's
/// machine identifier is stored next to the state: a restore needs the same one.
struct StatePaths {
    let state: URL
    let machineID: URL

    init(_ path: String) {
        var isDirectory: ObjCBool = false
        let exists = FileManager.default.fileExists(atPath: path, isDirectory: &isDirectory)
        if path.hasSuffix("/") || (exists && isDirectory.boolValue) {
            let directory = URL(fileURLWithPath: path, isDirectory: true)
            state = directory.appendingPathComponent("machine.vzvmsave")
            machineID = directory.appendingPathComponent("machine-id")
        } else {
            state = URL(fileURLWithPath: path)
            machineID = URL(fileURLWithPath: path + ".machine-id")
        }
    }
}

let mib: UInt64 = 1 << 20

/// `commandLine` with every tag of `tags` in its `pill.shares.ro=`, by which the
/// image's `init` mounts those shares read only: the framework refuses the
/// guest's writes to them, but virtio-fs does not tell the guest. Tags it names
/// already stay, first and once each, in one argument. Unchanged with no
/// read-only share, or without the `pill.shares=` that has `init` mount any (not
/// Pill's image). The same rule as pill-vm-krun's.
func withReadOnlyShares(_ commandLine: String, _ tags: [String]) -> String {
    let argument = "pill.shares.ro="
    let words = commandLine.split(whereSeparator: { $0.isWhitespace }).map(String.init)
    guard !tags.isEmpty, words.contains(where: { $0.hasPrefix("pill.shares=") }) else { return commandLine }
    let named = words.filter { $0.hasPrefix(argument) }
    var merged: [String] = []
    for tag in named.flatMap({ $0.dropFirst(argument.count).split(separator: ",").map(String.init) }) + tags where !merged.contains(tag) {
        merged.append(tag)
    }
    let whole = argument + merged.joined(separator: ",")
    if named == [whole] { return commandLine }
    return (words.filter { !$0.hasPrefix(argument) } + [whole]).joined(separator: " ")
}

// MARK: - Network

/// The Seatbelt profile pill-vm-net runs in: its program, the system's
/// libraries, what a resolver reads, its log and the network (it is the VM's
/// way out; what the guest may reach is its own policy). The same profile
/// pill-vm-krun gives it.
func networkProfile(program: String, log: String) -> String {
    func quoted(_ path: String) -> String {
        "\"" + path.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"") + "\""
    }
    // Seatbelt matches the real path (/tmp and /var are links into
    // /private); the log does not exist yet, its folder does. realpath(3),
    // not resolvingSymlinksInPath, which drops /private again.
    func real(_ path: String) -> String {
        guard let resolved = realpath(path, nil) else { return path }
        defer { free(resolved) }
        return String(cString: resolved)
    }
    let logURL = URL(fileURLWithPath: log)
    let programs = [program, real(program)]
    let logs = [log, real(logURL.deletingLastPathComponent().path) + "/" + logURL.lastPathComponent]
    var above: [String] = []
    for path in programs + logs {
        var url = URL(fileURLWithPath: path).deletingLastPathComponent()
        while url.path != "/" && !url.path.isEmpty {
            above.append("(literal \(quoted(url.path)))")
            url = url.deletingLastPathComponent()
        }
    }
    let etc = ["/etc/resolv.conf", "/private/etc/resolv.conf", "/var/run/resolv.conf", "/private/var/run/resolv.conf",
               "/etc/hosts", "/private/etc/hosts", "/etc/services", "/private/etc/services", "/etc/protocols", "/private/etc/protocols"]
        .map { "(literal \(quoted($0)))" }.joined(separator: " ")
    return """
    (version 1)
    (deny default)
    (allow process-exec \(programs.map { "(literal \(quoted($0)))" }.joined(separator: " ")))
    (allow file-read-data (literal "/"))
    (allow process-info* (target self))
    (allow signal (target self))
    (allow sysctl-read)
    (allow file-read* \(programs.map { "(literal \(quoted($0)))" }.joined(separator: " ")) (subpath "/usr/lib") (subpath "/System/Library") (subpath "/private/var/db/dyld") (subpath "/System/Cryptexes") (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random") \(etc))
    (allow file-read-metadata (literal "/") (literal "/etc") (literal "/private") (literal "/private/etc") (literal "/var") (literal "/private/var") (literal "/var/run") (literal "/private/var/run") \(above.joined(separator: " ")))
    (allow file-read* file-write* \(logs.map { "(literal \(quoted($0)))" }.joined(separator: " ")))
    (allow network* system-socket)
    (allow mach-lookup (global-name "com.apple.system.logger") (global-name "com.apple.SystemConfiguration.configd") (global-name "com.apple.dnssd.service") (global-name "com.apple.mDNSResponder"))

    """
}

/// Starts pill-vm-net for the VM's network device over a datagram socketpair
/// (its end as fd 3, in its own sandbox). Returns the VM's end. It ends when
/// every copy of that end is closed, or when this process ends.
func startNetwork(_ net: [String: Any]) throws -> Int32 {
    let program = try string(net, "program")
    guard program.hasPrefix("/"), FileManager.default.isExecutableFile(atPath: program) else {
        throw HelperError("the network program was not found: \(program)")
    }
    let log = try string(net, "log")
    let mac = try string(net, "mac")
    var fds: [Int32] = [0, 0]
    guard socketpair(AF_UNIX, SOCK_DGRAM, 0, &fds) == 0 else {
        throw HelperError("socketpair: \(String(cString: strerror(errno)))")
    }
    let (vmEnd, netEnd) = (fds[0], fds[1])
    for fd in fds {
        _ = fcntl(fd, F_SETFD, FD_CLOEXEC)
        var size: Int32 = 4 << 20
        setsockopt(fd, SOL_SOCKET, SO_SNDBUF, &size, socklen_t(MemoryLayout<Int32>.size))
        setsockopt(fd, SOL_SOCKET, SO_RCVBUF, &size, socklen_t(MemoryLayout<Int32>.size))
    }
    let lan = (net["lan"] as? Bool) ?? true
    let tailnet = (net["tailnet"] as? Bool) ?? false
    let argv = ["/usr/bin/sandbox-exec", "-p", networkProfile(program: program, log: log), program,
                "--fd", "3", "--mac", mac, "--lan=\(lan)", "--tailnet=\(tailnet)", "--log", log]
    var actions: posix_spawn_file_actions_t?
    posix_spawn_file_actions_init(&actions)
    defer { posix_spawn_file_actions_destroy(&actions) }
    posix_spawn_file_actions_addopen(&actions, 0, "/dev/null", O_RDONLY, 0)
    posix_spawn_file_actions_addopen(&actions, 1, "/dev/null", O_WRONLY, 0)
    posix_spawn_file_actions_adddup2(&actions, netEnd, 3)
    var cArgs: [UnsafeMutablePointer<CChar>?] = argv.map { strdup($0) } + [nil]
    defer { cArgs.forEach { free($0) } }
    var env: [UnsafeMutablePointer<CChar>?] = [nil]
    var pid: pid_t = 0
    let spawned = posix_spawn(&pid, argv[0], &actions, nil, &cArgs, &env)
    close(netEnd)
    guard spawned == 0 else {
        close(vmEnd)
        throw HelperError("the network process did not start: \(String(cString: strerror(spawned)))")
    }
    return vmEnd
}

// MARK: - Server

final class VMDelegate: NSObject, VZVirtualMachineDelegate {
    weak var server: Server?

    func guestDidStop(_ virtualMachine: VZVirtualMachine) {
        server?.vmStopped(reason: "the guest stopped")
    }

    func virtualMachine(_ virtualMachine: VZVirtualMachine, didStopWithError error: Error) {
        server?.vmStopped(reason: "the VM stopped with an error: \(describe(error))")
    }
}

/// One VM. Every VZ call and every field below is used on `queue` only.
final class Server {
    let queue = DispatchQueue(label: "dev.pill.vm-darwin.vm")
    let acceptQueue = DispatchQueue(label: "dev.pill.vm-darwin.accept")
    let delegate = VMDelegate()

    var vm: VZVirtualMachine?
    var configuration: VZVirtualMachineConfiguration?
    var memoryBytes: UInt64 = 0
    var machineIDData: Data?
    var guestPort: UInt32 = 0
    var execSocketPath: String?
    var listenFD: Int32 = -1
    var acceptSource: DispatchSourceRead?
    var booting = false
    /// Set once we stop the VM ourselves, so the delegate does not report it.
    var stopping = false
    /// A `stop` request waiting for the guest to finish a requested stop.
    var pendingStop: NSNumber?

    init() { delegate.server = self }

    // MARK: Request loop

    func run() {
        let thread = Thread { [self] in readLoop() }
        thread.name = "stdin"
        thread.start()
    }

    private func readLoop() {
        let maxFrame = 16 << 20
        while true {
            guard let header = readExactly(0, 4) else { break }
            let length = header.reduce(0) { $0 << 8 | Int($1) }
            if length > maxFrame {
                log("frame of \(length) bytes is too large, exiting")
                queue.async { self.shutdown(code: 1) }
                return
            }
            guard let body = readExactly(0, length) else { break }
            guard let object = try? JSONSerialization.jsonObject(with: body) as? [String: Any] else {
                log("ignoring a frame that is not a JSON object")
                continue
            }
            guard let id = object["id"] as? NSNumber else {
                log("ignoring a request without an id")
                continue
            }
            let method = object["method"] as? String ?? ""
            let params = object["params"] as? [String: Any] ?? [:]
            queue.async { self.dispatch(id: id, method: method, params: params) }
        }
        queue.async {
            log("stdin closed, stopping")
            self.shutdown(code: 0)
        }
    }

    private func dispatch(id: NSNumber, method: String, params: [String: Any]) {
        switch method {
        case "boot": boot(id: id, params: params)
        case "balloon": balloon(id: id, params: params)
        case "save": save(id: id, params: params)
        case "stop": stop(id: id)
        default: fail(id, "unknown method \"\(method)\"")
        }
    }

    private func reply(_ id: NSNumber, _ result: [String: Any] = [:]) {
        writeFrame(["id": id, "result": result])
    }

    private func fail(_ id: NSNumber, _ message: String) {
        writeFrame(["id": id, "error": message])
    }

    // MARK: boot

    private func boot(id: NSNumber, params: [String: Any]) {
        guard #available(macOS 13, *) else {
            fail(id, "macOS 13 or later is needed")
            return
        }
        guard vm == nil, !booting else {
            fail(id, "the VM is already booted")
            return
        }
        let restore: StatePaths?
        let config: VZVirtualMachineConfiguration
        do {
            let socketPath = try string(params, "exec_socket")
            let port = try unsigned(params, "guest_port")
            guard port > 0, port <= UInt64(UInt32.max) else { throw HelperError("guest_port is out of range") }
            restore = optionalString(params, "restore_from").map(StatePaths.init)
            config = try makeConfiguration(params, restore: restore)
            try config.validate()
            execSocketPath = socketPath
            guestPort = UInt32(port)
        } catch {
            fail(id, describe(error))
            return
        }
        configuration = config
        booting = true
        stopping = false
        let machine = newMachine(config)

        if let restore, canRestore(), FileManager.default.fileExists(atPath: restore.state.path) {
            restoreThenResume(id: id, machine: machine, from: restore.state)
        } else {
            coldStart(id: id)
        }
    }

    private func newMachine(_ config: VZVirtualMachineConfiguration) -> VZVirtualMachine {
        let machine = VZVirtualMachine(configuration: config, queue: queue)
        machine.delegate = delegate
        vm = machine
        return machine
    }

    private func canRestore() -> Bool {
        #if arch(arm64)
        if #available(macOS 14, *) { return true }
        #endif
        return false
    }

    private func restoreThenResume(id: NSNumber, machine: VZVirtualMachine, from url: URL) {
        #if arch(arm64)
        if #available(macOS 14, *) {
            machine.restoreMachineStateFrom(url: url) { [self] error in
                if let error {
                    log("restore failed, booting cold: \(describe(error))")
                    coldStart(id: id)
                    return
                }
                machine.resume { [self] result in
                    switch result {
                    case .success:
                        finishBoot(id: id, restored: true)
                    case .failure(let error):
                        log("resume after restore failed, booting cold: \(describe(error))")
                        coldStart(id: id)
                    }
                }
            }
            return
        }
        #endif
        coldStart(id: id)
    }

    /// Starts the VM from the kernel. A VM left paused or in error by a failed
    /// restore is stopped and replaced by a fresh one first.
    private func coldStart(id: NSNumber) {
        guard let config = configuration, let current = vm else { return }
        if current.canStart {
            start(id: id, machine: current)
        } else if current.canStop {
            current.stop { [self] _ in start(id: id, machine: newMachine(config)) }
        } else {
            start(id: id, machine: newMachine(config))
        }
    }

    private func start(id: NSNumber, machine: VZVirtualMachine) {
        machine.start { [self] result in
            switch result {
            case .success:
                finishBoot(id: id, restored: false)
            case .failure(let error):
                booting = false
                vm = nil
                fail(id, "the VM did not start: \(describe(error))")
            }
        }
    }

    private func finishBoot(id: NSNumber, restored: Bool) {
        booting = false
        do {
            try listen(path: execSocketPath ?? "")
        } catch {
            stopping = true
            if let machine = vm, machine.canStop { machine.stop { _ in } }
            vm = nil
            fail(id, describe(error))
            return
        }
        reply(id, ["restored": restored])
    }

    @available(macOS 13, *)
    private func makeConfiguration(_ params: [String: Any], restore: StatePaths?) throws -> VZVirtualMachineConfiguration {
        let kernel = try existingFile(try string(params, "kernel"), "kernel")
        let rootfs = try existingFile(try string(params, "rootfs"), "rootfs")
        let overlay = try existingFile(try string(params, "overlay"), "overlay")

        #if arch(x86_64)
        // An Intel Mac's boot loader takes a bzImage; an ELF vmlinux fails
        // deep in the framework with nothing useful to say.
        try requireBzImage(kernel)
        #endif
        let bootLoader = VZLinuxBootLoader(kernelURL: kernel)
        if let initrd = optionalString(params, "initrd") {
            bootLoader.initialRamdiskURL = try existingFile(initrd, "initrd")
        }

        let config = VZVirtualMachineConfiguration()

        // The platform's machine identifier must match the saved one to restore.
        let platform = VZGenericPlatformConfiguration()
        if let restore, let data = try? Data(contentsOf: restore.machineID),
           let identifier = VZGenericMachineIdentifier(dataRepresentation: data) {
            platform.machineIdentifier = identifier
        }
        machineIDData = platform.machineIdentifier.dataRepresentation
        config.platform = platform

        let cpus = Int(clamping: try unsigned(params, "cpus"))
        config.cpuCount = min(max(cpus, VZVirtualMachineConfiguration.minimumAllowedCPUCount),
                              VZVirtualMachineConfiguration.maximumAllowedCPUCount)

        // Memory must be a whole number of MiB inside the framework's limits.
        let wanted = try unsigned(params, "memory_mb").multipliedReportingOverflow(by: mib)
        let lower = (VZVirtualMachineConfiguration.minimumAllowedMemorySize + mib - 1) / mib * mib
        let upper = VZVirtualMachineConfiguration.maximumAllowedMemorySize / mib * mib
        let memory = min(max(wanted.overflow ? upper : wanted.partialValue, lower), upper)
        config.memorySize = memory
        memoryBytes = memory

        let rootDisk = try VZDiskImageStorageDeviceAttachment(url: rootfs, readOnly: true)
        let overlayDisk = try VZDiskImageStorageDeviceAttachment(url: overlay, readOnly: false)
        config.storageDevices = [VZVirtioBlockDeviceConfiguration(attachment: rootDisk),
                                 VZVirtioBlockDeviceConfiguration(attachment: overlayDisk)]

        var shares: [VZDirectorySharingDeviceConfiguration] = []
        var readOnlyTags: [String] = []
        for (index, item) in ((params["shares"] as? [Any]) ?? []).enumerated() {
            guard let share = item as? [String: Any] else { throw HelperError("share \(index) is not an object") }
            let tag = try string(share, "tag")
            let path = try string(share, "path")
            var isDirectory: ObjCBool = false
            guard FileManager.default.fileExists(atPath: path, isDirectory: &isDirectory), isDirectory.boolValue else {
                throw HelperError("shared folder not found: \(path)")
            }
            do {
                try VZVirtioFileSystemDeviceConfiguration.validateTag(tag)
            } catch {
                throw HelperError("share tag \"\(tag)\" is not valid: \(describe(error))")
            }
            let readOnly = (share["read_only"] as? Bool) ?? false
            // The framework's tags may hold what would end one on the command line.
            if readOnly, !tag.contains(where: { $0.isWhitespace || $0 == "," }) { readOnlyTags.append(tag) }
            let device = VZVirtioFileSystemDeviceConfiguration(tag: tag)
            let directory = VZSharedDirectory(url: URL(fileURLWithPath: path, isDirectory: true),
                                              readOnly: readOnly)
            device.share = VZSingleDirectoryShare(directory: directory)
            shares.append(device)
        }
        config.directorySharingDevices = shares

        bootLoader.commandLine = withReadOnlyShares((params["cmdline"] as? String) ?? "", readOnlyTags)
        config.bootLoader = bootLoader

        config.socketDevices = [VZVirtioSocketDeviceConfiguration()]
        config.memoryBalloonDevices = [VZVirtioTraditionalMemoryBalloonDeviceConfiguration()]
        config.entropyDevices = [VZVirtioEntropyDeviceConfiguration()]

        // The network device, through pill-vm-net; none without "network".
        // A saved state holds the device: the same address every boot.
        if let net = params["network"] as? [String: Any] {
            guard let address = VZMACAddress(string: try string(net, "mac")) else {
                throw HelperError("network.mac is not a MAC address")
            }
            let fd = try startNetwork(net)
            let device = VZVirtioNetworkDeviceConfiguration()
            device.macAddress = address
            device.attachment = VZFileHandleNetworkDeviceAttachment(fileHandle: FileHandle(fileDescriptor: fd, closeOnDealloc: true))
            config.networkDevices = [device]
        }

        // The guest's console (hvc0) is appended to console_log.
        if let consolePath = optionalString(params, "console_log") {
            let fd = open(consolePath, O_WRONLY | O_CREAT | O_APPEND | O_CLOEXEC, 0o600)
            guard fd >= 0 else {
                throw HelperError("cannot open console_log \(consolePath): \(String(cString: strerror(errno)))")
            }
            let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
            let console = VZVirtioConsoleDeviceSerialPortConfiguration()
            console.attachment = VZFileHandleSerialPortAttachment(fileHandleForReading: nil,
                                                                  fileHandleForWriting: handle)
            config.serialPorts = [console]
        }
        return config
    }

    // MARK: exec socket bridge

    private func listen(path: String) throws {
        guard !path.isEmpty else { throw HelperError("missing parameter \"exec_socket\"") }
        var address = sockaddr_un()
        let pathBytes = Array(path.utf8)
        guard pathBytes.count < MemoryLayout.size(ofValue: address.sun_path) else {
            throw HelperError("exec_socket path is too long for a unix socket: \(path)")
        }
        unlink(path)
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { throw HelperError("socket: \(String(cString: strerror(errno)))") }
        _ = fcntl(fd, F_SETFD, FD_CLOEXEC)
        address.sun_family = sa_family_t(AF_UNIX)
        address.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
        withUnsafeMutableBytes(of: &address.sun_path) { raw in
            raw.copyBytes(from: pathBytes)
            raw[pathBytes.count] = 0
        }
        // Create the socket owner-only from the start, then make sure with chmod.
        let oldMask = umask(0o177)
        let bound = withUnsafePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                bind(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        }
        umask(oldMask)
        guard bound == 0 else {
            let message = String(cString: strerror(errno))
            close(fd)
            throw HelperError("cannot bind exec_socket \(path): \(message)")
        }
        chmod(path, 0o600)
        guard Darwin.listen(fd, 64) == 0 else {
            let message = String(cString: strerror(errno))
            close(fd)
            unlink(path)
            throw HelperError("cannot listen on exec_socket \(path): \(message)")
        }
        _ = fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK)
        listenFD = fd

        let source = DispatchSource.makeReadSource(fileDescriptor: fd, queue: acceptQueue)
        source.setEventHandler { [weak self] in self?.acceptPending(fd) }
        source.resume()
        acceptSource = source
    }

    /// Runs on acceptQueue.
    private func acceptPending(_ listener: Int32) {
        while true {
            let client = accept(listener, nil, nil)
            if client < 0 {
                if errno == EINTR { continue }
                return
            }
            _ = fcntl(client, F_SETFD, FD_CLOEXEC)
            setBlocking(client)
            var noSigPipe: Int32 = 1
            setsockopt(client, SOL_SOCKET, SO_NOSIGPIPE, &noSigPipe, socklen_t(MemoryLayout<Int32>.size))
            queue.async { self.connectGuest(client: client) }
        }
    }

    private func connectGuest(client: Int32) {
        guard let device = vm?.socketDevices.first as? VZVirtioSocketDevice, !stopping else {
            close(client)
            return
        }
        device.connect(toPort: guestPort) { [self] result in
            switch result {
            case .failure(let error):
                log("guest port \(guestPort) refused a connection: \(describe(error))")
                close(client)
            case .success(let connection):
                bridge(client: client, connection: connection)
            }
        }
    }

    /// Copies bytes both ways until both directions end. The connection object
    /// owns the vsock descriptor, so it is kept alive and closed at the end.
    private func bridge(client: Int32, connection: VZVirtioSocketConnection) {
        let guest = connection.fileDescriptor
        setBlocking(guest)
        let lock = NSLock()
        var remaining = 2
        let finished = { [queue] in
            lock.lock()
            remaining -= 1
            let last = remaining == 0
            lock.unlock()
            guard last else { return }
            close(client)
            queue.async { connection.close() }
        }
        pump(from: client, to: guest, name: "exec->guest", done: finished)
        pump(from: guest, to: client, name: "guest->exec", done: finished)
    }

    private func pump(from source: Int32, to target: Int32, name: String, done: @escaping () -> Void) {
        let thread = Thread {
            let size = 64 * 1024
            let buffer = UnsafeMutableRawPointer.allocate(byteCount: size, alignment: 16)
            defer { buffer.deallocate() }
            while true {
                let n = read(source, buffer, size)
                if n < 0 && errno == EINTR { continue }
                if n <= 0 { break }
                if !writeAll(target, buffer, n) { break }
            }
            // Pass the end on: the other side sees EOF, and a reader blocked on
            // this side wakes up.
            Darwin.shutdown(target, SHUT_WR)
            Darwin.shutdown(source, SHUT_RD)
            done()
        }
        thread.name = name
        thread.start()
    }

    // MARK: balloon

    private func balloon(id: NSNumber, params: [String: Any]) {
        guard let machine = vm, !booting else {
            fail(id, "the VM is not running")
            return
        }
        guard let device = machine.memoryBalloonDevices.first as? VZVirtioTraditionalMemoryBalloonDevice else {
            fail(id, "the VM has no memory balloon")
            return
        }
        let target: UInt64
        do {
            let product = try unsigned(params, "target_mb").multipliedReportingOverflow(by: mib)
            target = product.overflow ? memoryBytes : product.partialValue
        } catch {
            fail(id, describe(error))
            return
        }
        let lower = (VZVirtualMachineConfiguration.minimumAllowedMemorySize + mib - 1) / mib * mib
        device.targetVirtualMachineMemorySize = min(max(target, lower), memoryBytes)
        reply(id, [:])
    }

    // MARK: save

    private func save(id: NSNumber, params: [String: Any]) {
        #if arch(arm64)
        if #available(macOS 14, *) {
            saveState(id: id, params: params)
            return
        }
        #endif
        fail(id, "saving a VM's state needs macOS 14 on Apple silicon")
    }

    #if arch(arm64)
    @available(macOS 14, *)
    private func saveState(id: NSNumber, params: [String: Any]) {
        guard let machine = vm, !booting, machine.state == .running || machine.state == .paused else {
            fail(id, "the VM is not running")
            return
        }
        let paths: StatePaths
        do {
            paths = StatePaths(try string(params, "path"))
            try FileManager.default.createDirectory(at: paths.state.deletingLastPathComponent(),
                                                    withIntermediateDirectories: true)
            try? FileManager.default.removeItem(at: paths.state)
        } catch {
            fail(id, describe(error))
            return
        }
        let writeState = { [self] in
            machine.saveMachineStateTo(url: paths.state) { [self] error in
                if let error {
                    // pill-node answers an error by stopping the VM instead.
                    fail(id, "saving the VM's state failed: \(describe(error))")
                    return
                }
                do {
                    try machineIDData?.write(to: paths.machineID, options: .atomic)
                } catch {
                    fail(id, "saving the machine identifier failed: \(describe(error))")
                    return
                }
                stopping = true
                machine.stop { [self] error in
                    if let error { log("stop after save: \(describe(error))") }
                    reply(id, [:])
                    shutdown(code: 0)
                }
            }
        }
        if machine.state == .paused {
            writeState()
        } else {
            machine.pause { [self] result in
                switch result {
                case .success: writeState()
                case .failure(let error): fail(id, "pausing the VM failed: \(describe(error))")
                }
            }
        }
    }
    #endif

    // MARK: stop

    private func stop(id: NSNumber) {
        stopping = true
        guard let machine = vm, machine.state != .stopped, machine.state != .error else {
            reply(id, [:])
            shutdown(code: 0)
            return
        }
        if machine.canStop {
            machine.stop { [self] error in
                if let error { log("stop: \(describe(error))") }
                reply(id, [:])
                shutdown(code: 0)
            }
        } else if machine.canRequestStop, (try? machine.requestStop()) != nil {
            // Wait for the guest; the delegate answers. Leave after 3 s regardless:
            // the VM goes away with this process.
            pendingStop = id
            queue.asyncAfter(deadline: .now() + 3) { [self] in
                guard let pending = pendingStop else { return }
                pendingStop = nil
                reply(pending, [:])
                shutdown(code: 0)
            }
        } else {
            reply(id, [:])
            shutdown(code: 0)
        }
    }

    /// Called by the delegate, on `queue`.
    func vmStopped(reason: String) {
        if let pending = pendingStop {
            pendingStop = nil
            reply(pending, [:])
            shutdown(code: 0)
            return
        }
        if stopping { return }
        stopping = true
        writeFrame(["event": "stopped", "reason": reason])
        shutdown(code: 0)
    }

    /// Stops the VM if it still runs, removes the exec socket and exits.
    func shutdown(code: Int32) {
        stopping = true
        let leave = { [self] in
            acceptSource?.cancel()
            if listenFD >= 0 { close(listenFD) }
            if let path = execSocketPath, listenFD >= 0 { unlink(path) }
            exit(code)
        }
        if let machine = vm, machine.canStop {
            queue.asyncAfter(deadline: .now() + 3) { leave() }
            machine.stop { _ in leave() }
        } else {
            leave()
        }
    }
}

func setBlocking(_ fd: Int32) {
    let flags = fcntl(fd, F_GETFL)
    if flags >= 0 { _ = fcntl(fd, F_SETFL, flags & ~O_NONBLOCK) }
}

// MARK: - Main

signal(SIGPIPE, SIG_IGN)

let arguments = CommandLine.arguments
switch arguments.count > 1 ? arguments[1] : "" {
case "probe":
    runProbe()
case "serve":
    let server = Server()
    server.run()
    dispatchMain()
default:
    log("usage: pill-vm-darwin probe | serve")
    exit(2)
}
