void small(int x,int y,int w,W t,int id,bool enabled){
 if(enabled)button(x,y,w,t,id);else label(x,y+7,w,13,L"Unavailable",muted,500,true);
}
int rowsShown(){return page==3?8:page==2?5:4;}
void list(bool logs){
 bool ready=live->kind==page&&live->ok&&(!logs||live->logid==selectedLog);
 int y=logs?183:page==2?136:357,n=rowsShown();
 if(logs){if(selectedLog)button(248,132,127,L"All logs",31);
 label(selectedLog?394:249,138,495,15,selectedLog?L"Log entries":L"Select a backup to view its log",muted,500);}
 box(248,y,704,n*40+16,12,panel,line);
 if(!ready||live->error||!live->rows){
 label(268,y+18,650,15,!ready?(job?L"Loading...":L"Client data unavailable"):live->error?live->error:logs?L"No log entries returned.":page==2?L"No file backups yet.":!permitted(live->caps,12)?L"Backup paths restricted by policy.":L"No backup paths reported.",muted);
 }else for(int i=0;i<n&&i+offset<live->rows;i++){
 int a=y+8+40*i;bool hot=target(258,a,684,39,40+i);if(hot)box(258,a,684,39,6,tint);
 label(268,a+7,page==2?450:607,14,live->lines[offset+i],ink);
 if(page==2){Job j=(Job)live->ids[offset+i];label(735,a+7,155,13,jobText(j),j==Broken?(dark?0xfca5a5:0xb91c1c):j==WithErrors?(dark?0xfcd34d:0x994910):muted,j==Broken||j==WithErrors?600:400);}
 glyph(900,a+7,L"\uE76C",blue);}
 if(ready&&logs&&live->admin)button(268,y+58,260,L"Open logs as administrator",18,true);
 int b=y+40*n+29;
 if(ready&&offset>0)button(248,b,109,L"Previous",32);
 if(ready&&offset+n<live->rows)button(838,b,114,L"Next",33);
 if(ready&&live->rows){wchar_t txt[90]={};number(txt,offset+1);append(txt,L" - ");number(txt,min2(offset+n,live->rows));append(txt,L"   /   ");number(txt,live->rows);if(live->rows==250)append(txt,L"  (limit)");label(384,b+6,419,14,txt,muted,400,true);}
}
void content(){
 Data& d=*live;
 if(page==0){
 box(248,137,704,136,14,panel,line);U c=d.ok?(dark?0x6ee7b7:0x147544):(dark?0xfcd34d:0x994910);
 box(270,175,59,59,16,d.ok?(dark?0x163d36:0xe3f8ef):(dark?0x48351b:0xfff5dc));glyph(288,192,d.ok?L"\uE73E":L"\uE946",c);
 label(349,156,550,12,L"LOCAL URBACKUP SERVICE",muted,600);label(349,182,550,24,d.ok?L"Service responding":statusText(),c,600);
 label(349,222,578,14,d.ok?folder:job?L"Connecting...":d.error?d.error:L"Connection unavailable",muted);
 box(248,291,344,97,12,panel,line);box(608,291,344,97,12,panel,line);
 label(268,305,300,13,L"Last file backup",muted);label(268,332,305,19,d.ok?d.last:L"Unknown",ink,600);if(d.ok&&*d.when)label(268,362,305,12,d.when,muted);
 label(628,305,298,13,L"Backup server",muted);label(628,332,298,19,d.ok?d.server:L"Unknown",ink,600);
 if(d.ok&&d.link!=Ready)label(249,111,704,13,linkHint(d.link),muted);
 box(248,406,704,119,12,panel,line);label(268,420,440,17,L"Current activity",ink,600);
 label(268,452,530,15,!d.ok?L"Waiting for status":!d.active?L"No active operations":activity(d.action),muted);
 if(d.active&&d.percent>=0&&d.percent<=100){wchar_t pct[12]={};number(pct,d.percent);append(pct,L"%");label(842,451,88,15,pct,blue,600,true);box(268,492,660,7,3,line);if(d.percent)box(268,492,660*d.percent/100,7,3,blue);}
 button(248,545,160,L"Backups",35,true);button(425,545,160,L"View logs",36);
 label(700,552,130,13,L"Last local check",muted);label(842,552,103,14,stamp,ink,600);
 }else if(page==1){
 for(int i=0;i<4;i++){int x=248+360*(i%2),y=138+147*(i/2);
 box(x,y,344,132,12,panel,line);glyph(x+17,y+18,i<2?L"\uE8B7":L"\uEDA2",blue);label(x+54,y+17,280,17,title(20+i),ink,600);
 label(x+20,y+48,304,13,i%2?L"Changes since the last backup":i<2?L"All selected files":L"Complete volume image",muted);
 if(d.ok&&permitted(d.caps,20+i))button(x+20,y+80,304,L"Start backup",20+i,true);else label(x+20,y+86,304,14,!d.ok?L"Unavailable":blockedText(d.link),muted,500,true);}
 if(d.ok&&d.link!=Ready)label(248,111,704,13,linkHint(d.link),muted);
 box(248,433,704,81,12,panel,line);label(268,458,284,16,L"Active backup controls",ink,600);
 if(d.ok&&!d.active)label(592,461,337,13,L"No backup running",muted,500,true);
 else{small(592,454,156,L"Pause",24,d.ok&&d.active&&permitted(d.caps,24));small(770,454,159,L"Resume",25,d.ok&&d.active&&permitted(d.caps,25));}
 button(248,542,178,L"Backup paths",37);small(449,542,239,L"UrBackup components",13,d.ok&&permitted(d.caps,13));
 }else if(page==2){
 label(248,111,704,13,d.ok&&d.kind==2?sourceText(d.source):L"Backups of this computer",muted);list(false);
 // The server can allow access to backups but not file restore (DONT_ALLOW_FILE_RESTORE, 1<<13); UrBackup's own
 // tray then says "Access backups". The server enforces it; this only keeps the wording honest.
 bool restore=!(d.caps&8192);
 box(248,420,344,164,12,panel,line);label(268,437,304,17,L"Files and folders",ink,600);
 if(d.ok&&(d.caps&4096)){label(268,472,304,13,restore?L"Opens UrBackup in your browser.":L"File restore is off; you can look at them.",muted);button(268,528,304,restore?L"Browse backups":L"View backups",17);}
 else{label(268,472,304,13,L"To get files back, open this computer in",muted);label(268,494,304,13,L"St0r's web interface and choose a backup.",muted);}
 box(608,420,344,164,12,panel,line);label(628,437,304,17,L"Windows components",ink,600);
 label(628,472,304,13,L"Opens UrBackup's recovery wizard.",muted);
 small(628,528,304,L"UrBackup wizard",14,d.ok&&permitted(d.caps,14));
 }else if(page==3)list(true);
 else {
 box(248,136,704,139,12,panel,line);label(267,149,660,16,L"Desktop UI 0.9",ink,600);label(267,181,650,14,found?folder:L"Default UrBackup folder not found",muted);
 label(268,225,180,13,L"Install: needs a signed build",muted,500,true);small(466,218,198,L"UrBackup settings",15,d.ok&&permitted(d.caps,15));button(683,218,244,hiddenPref?L"Close to tray: on":L"Close to tray: off",34);
 label(248,304,340,19,L"Backup paths",ink,600);small(748,297,204,L"Edit in UrBackup",12,d.ok&&permitted(d.caps,12));list(false);
 }
 label(248,600,700,13,note?note:job?L"Refreshing...":L"",blue,500);
}
