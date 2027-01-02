void small(int x,int y,int w,W t,int id,bool enabled){
 if(enabled)button(x,y,w,t,id);else label(x,y+7,w,13,L"Unavailable",muted,500,true);
}
int rowsShown(){return page==3?8:page==2?opened?7:5:4;}
// The opened backup's folder on the server, its files, and what can be done with the chosen one.
bool browsing(){return page==2&&opened;}
bool canRestore(){return live->ok&&live->link==Ready&&!(live->caps&8192)&&*chosen;}
void list(bool logs){
 bool files=browsing(),ready=live->kind==page&&live->ok&&(!logs||live->logid==selectedLog)&&(page!=2||(live->browse==opened&&!lstrcmpW(live->path,openedPath)));
 int y=logs||files?183:page==2?136:357,n=rowsShown();
 if(logs){if(selectedLog)button(248,132,127,L"All logs",31);
 label(selectedLog?394:249,138,495,15,selectedLog?L"Log entries":L"Select a backup to view its log",muted,500);}
 box(248,y,704,n*40+16,12,panel,line);
 if(!ready||live->error||!live->rows){
 label(268,y+18,650,15,!ready?(job?L"Loading...":L"Client data unavailable"):live->error?live->error:logs?L"No log entries returned.":page==2?L"No file backups yet.":!permitted(live->caps,12)?L"Backup paths restricted by policy.":L"No backup paths reported.",muted);
 }else for(int i=0;i<n&&i+offset<live->rows;i++){
 int a=y+8+40*i;bool hot=target(258,a,684,39,40+i);if(hot)box(258,a,684,39,6,tint);
 if(files){
 bool dir=live->dirs[offset+i];wchar_t whole[1400]={};append(whole,openedPath);append(whole,L"/");append(whole,live->lines[offset+i]);
 if(!lstrcmpW(whole,chosen))box(258,a,684,39,6,tint,blue);
 glyph(266,a+7,dir?L"\uE8B7":L"\uE8A5",dir?blue:muted);label(302,a+7,470,14,live->lines[offset+i],ink,dir?600:400);
 if(!dir&&live->sizes[offset+i]>=0){wchar_t t[40]={};amount(t,live->sizes[offset+i]);label(780,a+7,115,13,t,muted);}
 if(dir)glyph(900,a+7,L"\uE76C",blue);
 continue;}
 label(268,a+7,page==2?450:607,14,live->lines[offset+i],ink);
 if(page==2){Job j=(Job)live->ids[offset+i];label(735,a+7,155,13,jobText(j),j==Broken?(dark?0xfca5a5:0xb91c1c):j==WithErrors?(dark?0xfcd34d:0x994910):muted,j==Broken||j==WithErrors?600:400);}
 glyph(900,a+7,L"\uE76C",blue);}
 if(ready&&logs&&live->admin)button(268,y+58,260,L"Open logs as administrator",18,true);
 int b=y+40*n+29;
 if(ready&&offset>0)button(248,b,109,L"Previous",32);
 if(ready&&offset+n<live->rows)button(838,b,114,L"Next",33);
 if(ready&&live->rows){wchar_t txt[90]={};number(txt,offset+1);append(txt,L" - ");number(txt,min2(offset+n,live->rows));append(txt,L"   /   ");number(txt,live->rows);if(files?live->more:live->rows==250)append(txt,L"  (limit)");label(384,b+6,419,14,txt,muted,400,true);}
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
 if(d.ok&&d.active){
 bool known=d.percent>=0&&d.percent<=100;wchar_t text[300]={};
 if(known){number(text,d.percent);append(text,L"%");label(842,451,88,15,text,blue,600,true);text[0]=0;}
 box(268,480,660,7,3,line);if(known&&d.percent)box(268,480,660*d.percent/100,7,3,blue);
 // No percentage: UrBackup is going through the disk for changed files, which can take longer than copying them.
 if(!known){append(text,L"Preparing: looking for changed files");if(d.eta>0){append(text,L"      ");timeLeft(text,d.eta);}}
 else progress(text,d.percent,d.done,d.total,d.speed,d.eta);
 if(!*text)append(text,L"UrBackup reports no speed or remaining time for this step.");
 label(268,496,d.active>1?460:660,13,text,muted);
 if(d.active>1){wchar_t more[40]={};append(more,L"+ ");number(more,d.active-1);append(more,L" more running");label(740,496,188,13,more,muted,500,true);}
 }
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
 }else if(browsing()){
 label(248,111,704,13,openedTitle,muted);button(248,137,134,L"All backups",38);if(*openedPath)button(394,137,118,L"Up",39);
 label(528,144,424,14,*openedPath?openedPath+1:L"Top folder",ink,600);list(false);
 wchar_t text[600]={};W leaf=chosen;for(W c=chosen;*c;c++)if(*c=='/')leaf=c+1;
 if(d.caps&8192)append(text,L"The server has turned file restore off for this computer.");
 else if(!*chosen)append(text,L"Choose a file, or open the folder you want back.");
 else{append(text,lstrcmpW(chosen,openedPath)?L"File: ":L"This folder: ");append(text,leaf);}
 label(248,519,704,14,text,ink,500);
 if(canRestore()){button(248,548,330,L"Restore a copy to Documents",51,true);button(594,548,358,L"Restore to where it was",50);}
 else if(openedRemote)button(248,548,330,L"Open this backup in St0r",62);
 }else if(page==2){
 label(248,111,704,13,d.ok&&d.kind==2?sourceText(d.source):L"Backups of this computer",muted);list(false);
 // The server can allow access to backups but not file restore (DONT_ALLOW_FILE_RESTORE, 1<<13); UrBackup's own
 // tray then says "Access backups". The server enforces it; this only keeps the wording honest.
 bool restore=!(d.caps&8192);
 box(248,420,344,164,12,panel,line);label(268,437,304,17,L"Files and folders",ink,600);
 label(268,467,304,13,restore?L"Choose a file backup above to open it and":L"The server has turned file restore off.",muted);
 label(268,487,304,13,restore?L"restore files or folders.":L"You can still look at the files.",muted);
 if(d.ok&&(d.caps&4096))button(268,528,304,L"Browse in UrBackup",17);
 box(608,420,344,164,12,panel,line);label(628,437,304,17,L"Whole computer or disk",ink,600);
 label(628,467,304,13,L"Needs an image backup. Windows cannot replace",muted);label(628,487,304,13,L"its own disk while it runs; St0r shows how.",muted);
 button(628,528,d.ok&&permitted(d.caps,14)?146:304,L"Restore guide",41+20);
 if(d.ok&&permitted(d.caps,14))button(786,528,146,L"Components",14);
 }else if(page==3)list(true);
 else {
 box(248,136,704,139,12,panel,line);label(267,149,660,16,L"Desktop UI 0.10",ink,600);label(267,181,650,14,found?folder:L"Default UrBackup folder not found",muted);
 label(268,225,180,13,L"Install: needs a signed build",muted,500,true);small(466,218,198,L"UrBackup settings",15,d.ok&&permitted(d.caps,15));button(683,218,244,hiddenPref?L"Close to tray: on":L"Close to tray: off",34);
 label(248,304,340,19,L"Backup paths",ink,600);small(748,297,204,L"Edit in UrBackup",12,d.ok&&permitted(d.caps,12));list(false);
 }
 label(248,600,700,13,note?note:job?L"Refreshing...":L"",blue,500);
}
