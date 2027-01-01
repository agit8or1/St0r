// Wording shared with St0r's web interface. Pure functions, tested in desktop/tests/format_test.cpp.
// UrBackup's local service names activities by code (ClientConnector::actionToStr); the web interface spells them out.
W activity(const char*code){
 static const struct{const char*code;W text;}names[]={
 {"INCR",L"Incremental file backup"},{"FULL",L"Full file backup"},{"INCRI",L"Incremental image backup"},{"FULLI",L"Full image backup"},
 {"R_INCR",L"Resumed incremental file backup"},{"R_FULL",L"Resumed full file backup"},
 {"RESTORE_IMAGE",L"Restoring image"},{"RESTORE_FILES",L"Restoring file"}};
 for(auto&n:names)if(equal(code,n.code))return n.text;
 return L"Operation in progress";
}
// How far the connection to the backup server is. After every start UrBackup waits 3 minutes for a server on the local
// network before it connects over the internet, and it opens the command channel some time after that. Backups are
// started and listed only through that channel. "internet_connected" stays true when the server refuses the login, so the
// status text (a JSON string, or null) decides. Without internet settings a server on the local network connects by
// itself and UrBackup reports "no_server" until then.
enum Link{Offline,Starting,Unreachable,NoServer,Refused,Waiting,Ready};
bool starts(const char*s,const char*t){while(*t&&*s==*t){s++;t++;}return !*t;}
Link linkState(bool channel,bool connected,const char*status){
 if(channel)return Ready;
 if(!status)return Offline;
 if(starts(status,"\"error:Authentication failure"))return Refused;
 if(starts(status,"\"wait_local\"")||starts(status,"\"initializing\""))return Starting;
 if(starts(status,"\"connecting_failed\""))return Unreachable;
 if(starts(status,"\"no_server\""))return NoServer;
 if(starts(status,"\"connected_local\""))return Waiting; // a server on the local network has been in contact
 return connected&&starts(status,"\"connected\"")?Waiting:Offline;
}
W serverText(Link l){return l==Ready?L"Connected":l==Waiting?L"Connected, getting ready":l==Starting?L"Connecting...":l==Unreachable?L"Cannot be reached":l==NoServer?L"No server found":l==Refused?L"Connection refused":L"Not connected";}
W blockedText(Link l){return l==Ready?L"Turned off by the server":l==Waiting?L"Getting ready":l==Starting?L"Connecting...":l==Refused?L"Refused by the server":l==Unreachable?L"Server cannot be reached":L"No server connected";}
W linkHint(Link l){
 return l==Waiting?L"Connected to the server. Backups can be started here once it is ready, usually within a few minutes."
  :l==Starting?L"UrBackup has just started. It connects to its server about 3 minutes after every start."
  :l==Unreachable?L"The backup server does not answer. Check the internet connection; UrBackup tries again every 5 minutes."
  :l==NoServer?L"No backup server has contacted this computer, and none is set for connecting over the internet."
  :l==Refused?L"The server does not accept this computer. Install the client again with a new download from St0r."
  :L"Not connected to the server at the moment. UrBackup keeps trying.";
}
// What became of asking the server for this computer's file backups (the first character of UrBackup's answer).
enum Listing{NotAsked,Listed,NoAccess,Failed};
// UrBackup gives each installation new access rights, so a reinstalled client cannot open the backups made before.
W listingText(Listing s,Link l,bool tokens){
 if(l!=Ready)return l==Starting||l==Waiting?L"Backups are listed here once the server is connected.":linkHint(l);
 if(!tokens)return L"This Windows account has no access to backups yet. It gets access with the next file backup.";
 return s==Listed?L"No file backups yet."
  :s==NoAccess?L"No backups this account can open. After a new installation, only backups made since then are listed."
  :s==Failed?L"The server did not send the list. Refresh to try again.":L"Loading...";
}
void size(wchar_t*d,I bytes){
 static const W units[]={L" MB",L" GB",L" TB"};
 if(bytes<1048576){append(d,L"less than 1 MB");return;}
 int u=0;I tenths=bytes*10/1048576;while(tenths>=10240&&u<2){tenths/=1024;u++;}
 number(d,tenths/10);if(tenths<100&&tenths%10){append(d,L".");number(d,tenths%10);}
 append(d,units[u]);
}
// How long ago, in the web interface's words and with its rounding.
void ago(wchar_t*d,I seconds){
 I m=seconds<0?0:(seconds+30)/60;
 if(m<1){append(d,L"less than a minute ago");return;}
 bool about=m>=45&&m<1440;I n=m;W unit=L" minute";
 if(m>=525600){append(d,L"over a year ago");return;}
 if(m>=43200){n=(m+21600)/43200;unit=L" month";about=m<86400;}
 else if(m>=1440){n=m<2520?1:(m+720)/1440;unit=L" day";}
 else if(m>=45){n=m<90?1:(m+30)/60;unit=L" hour";}
 if(about)append(d,L"about ");
 number(d,n);append(d,unit);append(d,n==1?L" ago":L"s ago");
}
// A job in the history from St0r (backend/src/services/endpointHistory.ts), in the web interface's words.
enum Job{Stored,WithErrors,Broken,CleanedUp,Restored};
Job jobState(bool restore,const char*state){ // `state` starts at the JSON string
 if(starts(state,"\"failed\""))return Broken;
 return restore?Restored:starts(state,"\"errors\"")?WithErrors:starts(state,"\"removed\"")?CleanedUp:Stored;
}
W jobText(Job j){return j==Stored?L"Stored":j==WithErrors?L"Stored, with errors":j==Broken?L"Failed":j==CleanedUp?L"Cleaned up":L"Done";}
W jobHelp(Job j){
 return j==Broken?L"This did not finish. Its log is in St0r's web interface, under this computer."
  :j==CleanedUp?L"This backup was made, and has been deleted from the server since: only as many backups are kept as the server is set to keep."
  :j==Restored?L"Files or a disk were restored to this computer."
  :j==WithErrors?L"This backup is on the server, but something in it could not be read. Its log is in St0r's web interface, where you can also get files back from it."
  :L"This backup is on the server. To get files back from it, open this computer in St0r's web interface and choose the backup there.";
}
W kindText(bool image,bool restore,bool full){return restore?image?L"Image restore":L"File restore":image?full?L"Full image backup":L"Incremental image backup":full?L"Full file backup":L"Incremental file backup";}
// Whether the history could be read from St0r, and what to say if not.
enum Source{Asking,NotSetUp,FromSt0r,Untrusted,NotReached,NotAccepted,BadAnswer};
W sourceText(Source s){
 return s==Asking?L"Asking St0r for the full history..."
  :s==FromSt0r?L"All backups of this computer, from St0r"
  :s==NotSetUp?L"File backups since installation. For the full history, download this app from St0r again."
  :s==Untrusted?L"File backups since installation. Windows does not trust St0r's certificate."
  :s==NotReached?L"File backups since installation. St0r cannot be reached at the moment."
  :s==NotAccepted?L"File backups since installation. For the full history, download this app from St0r again."
  :L"File backups since installation. St0r did not send the full history.";
}
