// Windows Script Host JScript, NOT Node.js. Started by Task Scheduler.
// No detached child: wait and return the watchdog's exit code to Task Scheduler.
(function () {
    function quotePath(value) {
        value = String(value);
        // WScript.Shell.Run expands percent-delimited environment variables.
        // Reject ambiguous path arguments rather than silently expanding them.
        if (!value || /["%\r\n]/.test(value)) throw new Error("Invalid path");
        return '"' + value + '"';
    }
    try {
        var args = WScript.Arguments;
        if (args.length === 1 && args.Item(0) === "/check") {
            new ActiveXObject("WScript.Shell");
            WScript.Quit(0);
            return;
        }
        if (args.length !== 3) {
            WScript.Quit(2);
            return;
        }
        var shell = new ActiveXObject("WScript.Shell");
        var command = quotePath(args.Item(0)) + " " +
                      quotePath(args.Item(1)) + " " +
                      quotePath(args.Item(2));
        // Hidden window, synchronous wait, direct executable (no cmd.exe).
        var code = shell.Run(command, 0, true);
        WScript.Quit(code);
    } catch (error) {
        WScript.Quit(1);
    }
}());
