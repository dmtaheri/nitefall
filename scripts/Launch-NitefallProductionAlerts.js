// Windows Script Host; one-shot job, hidden console, actual child exit code.
(function(){
 function q(v){v=String(v);if(!v||/["%\r\n]/.test(v))throw Error();return '"'+v+'"'}
 try{var a=WScript.Arguments;if(a.length!==4||!/^(monitor|audit)$/.test(String(a.Item(3))))WScript.Quit(2);
 var cmd=q(a.Item(0))+' -NoProfile -NonInteractive -ExecutionPolicy Bypass -File '+q(a.Item(1))+' -Node '+q(a.Item(2))+' -Mode '+String(a.Item(3));
 WScript.Quit(new ActiveXObject('WScript.Shell').Run(cmd,0,true));
 }catch(e){WScript.Quit(1)}
}());
