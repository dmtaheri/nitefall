// Windows Script Host: keep the supervisor running without a console popup.
var a=WScript.Arguments;
if(a.length===1&&a.Item(0)==="/check")WScript.Quit(0);
if(a.length!==2)WScript.Quit(2);
function q(s){if(/["%\r\n]/.test(s))throw new Error("Invalid path");return '"'+s+'"';}
try{var shell=new ActiveXObject("WScript.Shell");WScript.Quit(shell.Run(q(a.Item(0))+" "+q(a.Item(1)),0,true));}catch(e){WScript.Quit(1);}
