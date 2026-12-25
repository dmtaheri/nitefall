// Windows Script Host JScript, not Node.js; hide console, wait, propagate exit.
(function () {
    function q(value) {
        value=String(value);
        if(!value||/["%\r\n]/.test(value))throw new Error("Invalid argument");
        return '"'+value+'"';
    }
    try {
        var a=WScript.Arguments;
        if(a.length!==3||!/^(scheduled-backup|restore-test)$/.test(String(a.Item(2))))WScript.Quit(2);
        var shell=new ActiveXObject("WScript.Shell");
        WScript.Quit(shell.Run(q(a.Item(0))+" "+q(a.Item(1))+" "+q(a.Item(2)),0,true));
    }catch(e){WScript.Quit(1);}
}());
