// St0r Desktop UI, independent companion for the installed Windows client.
// SPDX-License-Identifier: MIT. Contributed by Dezperados under the MIT License (see desktop/README.md); St0r's
// LICENSE in the repository root applies.
#include "St0rLogo.h"
using H=void*; using U=unsigned; using I=long long; using W=const wchar_t*;
struct R{int x,y,r,b;};
struct WC{U style; I(*proc)(H,U,I,I);int a,b;H inst,icon,cursor,brush; W menu,name;};
struct Time{unsigned short y,m,dow,d,h,min,s,ms;};
static_assert(sizeof(WC)==72 && sizeof(wchar_t)==2);
extern "C" {
// KERNEL32
U GetPrivateProfileIntW(W,W,int,W);U GetPrivateProfileStringW(W,W,W,wchar_t*,U,W);int WritePrivateProfileStringW(W,W,W,W);
U GetModuleFileNameW(H,wchar_t*,U);H CreateFileW(W,U,U,H,U,U,H); int ReadFile(H,H,U,U*,H);int MultiByteToWideChar(U,U,const char*,int,wchar_t*,int);int FileTimeToSystemTime(I*,Time*);int SystemTimeToTzSpecificLocalTime(H,Time*,Time*);void GetSystemTimeAsFileTime(I*);H FindFirstFileW(W,H);int FindNextFileW(H,H);int FindClose(H);H CreateThread(H,I,U(*)(H),H,U,U*);U WaitForSingleObject(H,U);U GetTickCount();int lstrcmpiW(W,W);int lstrcmpW(W,W);int CreateDirectoryW(W,H);int RemoveDirectoryW(W);W GetCommandLineW();

// USER32
int ShowWindow(H,int);int SetForegroundWindow(H);H CreatePopupMenu();int AppendMenuW(H,U,I,W);int TrackPopupMenu(H,U,int,int,int,H,H);int DestroyMenu(H);int GetCursorPos(int*);U RegisterWindowMessageW(W);int PostMessageW(H,U,I,I);H FindWindowW(W,W);int IsWindowVisible(H);

// ADVAPI32
int QueryServiceStatusEx(H,U,H,U,U*);unsigned char SystemFunction036(H,U);int RegGetValueW(H,W,W,U,H,H,U*);

// SHELL32
int Shell_NotifyIconW(U,H);int SHFileOperationW(H);I ShellExecuteW(H,W,W,W,W,int);

// WS2_32
int WSAStartup(unsigned short,H);I socket(int,int,int);int connect(I,H,int);int getsockname(I,H,int*);int setsockopt(I,int,int,H,int);int send(I,const char*,int,int);int recv(I,char*,int,int);int closesocket(I);

// IPHLPAPI
U GetExtendedTcpTable(H,U*,int,U,U,U);

// WINHTTP
H WinHttpOpen(W,U,W,W,U);H WinHttpConnect(H,W,unsigned short,U);H WinHttpOpenRequest(H,W,W,W,W,H,U);int WinHttpSetTimeouts(H,int,int,int,int);int WinHttpSetOption(H,U,H,U);int WinHttpSendRequest(H,W,U,H,U,U,I);int WinHttpReceiveResponse(H,H);int WinHttpQueryHeaders(H,U,W,H,U*,U*);int WinHttpReadData(H,H,U,U*);int WinHttpCloseHandle(H);

// KERNEL32
H GetModuleHandleW(W); void ExitProcess(U); int GetComputerNameW(wchar_t*,U*); U GetFileAttributesW(W); U GetLastError(); void GetLocalTime(Time*);
int CreateProcessW(W,wchar_t*,H,H,int,U,H,W,H,H); int CloseHandle(H);

// USER32
int SetProcessDPIAware(); int GetSystemMetrics(int); H LoadCursorW(H,W); H CreateIconFromResourceEx(const unsigned char*,U,int,U,int,int,U);
unsigned short RegisterClassW(WC*); H CreateWindowExW(U,W,W,U,int,int,int,int,H,H,H,H);
int GetMessageW(H,H,U,U); int TranslateMessage(H); I DispatchMessageW(H); I DefWindowProcW(H,U,I,I);
void PostQuitMessage(int); int InvalidateRect(H,R*,int); H BeginPaint(H,H); int EndPaint(H,H); int GetClientRect(H,R*); int DrawTextW(H,W,int,R*,U);
int MessageBoxW(H,W,W,U); I SetTimer(H,I,U,H); H SetCursor(H); int DestroyWindow(H); int DrawIconEx(H,int,int,H,int,int,U,H,U);
int AdjustWindowRect(R*,U,int); int SystemParametersInfoW(U,U,H,U);

// GDI32
H CreateSolidBrush(U); H CreatePen(int,int,U); H SelectObject(H,H); int DeleteObject(H); int RoundRect(H,int,int,int,int,int,int);
int SetBkMode(H,int); U SetTextColor(H,U); H CreateFontW(int,int,int,int,int,U,U,U,U,U,U,U,U,W);
H CreateCompatibleDC(H); H CreateCompatibleBitmap(H,int,int); int BitBlt(H,int,int,int,int,H,int,int,U); int DeleteDC(H);
int MoveToEx(H,int,int,H); int LineTo(H,int,int);

// ADVAPI32
H OpenSCManagerW(W,W,U); H OpenServiceW(H,W,U); int QueryServiceStatus(H,U*); int CloseServiceHandle(H);

// SHELL32
int SHGetFolderPathW(H,int,H,U,wchar_t*);

}
// Stack protection without a C runtime: make.sh builds with -fstack-protector-strong
// -mstack-protector-guard=global, so the compiler checks this guard on return from functions with
// arrays. start() gives it a random value (RtlGenRandom) before anything else runs. A mismatch means
// the stack was overwritten: end the process at once with __fastfail(FAST_FAIL_STACK_COOKIE_CHECK_FAILURE),
// as MSVC's /GS does, instead of returning into corrupted memory.
extern "C" {
unsigned long long __stack_chk_guard=0x2b992ddfa23249d6ULL;
[[noreturn]] void __stack_chk_fail(){for(;;)__asm__ volatile("int $0x29"::"c"(2));}
}
static H win,logo,arrow,hand,dc;
static int page,scale,dx,dy,focus=-1,hover=-1,state;
static bool dark,found;
static W note;
static wchar_t device[256],folder[320],exe[360],stamp[]=L"00:00:00";
static U bg,panel,ink,muted,line,blue,tint;
struct Target {R rect;int action;};
static Target targets[32];static int count;
int min2(int a,int b){return a<b?a:b;}
int len(W s){int i=0;while(s[i])++i;return i;}
void append(wchar_t*d,W s){d+=len(d);while(*s)*d++=*s++;*d=0;}
void two(int i,int n){stamp[i]=48+n/10;stamp[i+1]=48+n%10;}
void check(){
 Time t;GetLocalTime(&t);two(0,t.h);two(3,t.min);two(6,t.s);
 state=-1; H mgr=OpenSCManagerW(nullptr,nullptr,1);
 if(mgr){H svc=OpenServiceW(mgr,L"UrBackupClientBackend",4);
 if(svc){U status[7];if(QueryServiceStatus(svc,status))state=status[1];CloseServiceHandle(svc);}
 else if(GetLastError()==1060)state=0;
 CloseServiceHandle(mgr);}
 found=false;
 for(int k=0;k<2&&!found;k++){
  if(SHGetFolderPathW(nullptr,k?42:38,nullptr,0,folder)!=0)continue;
  append(folder,L"\\UrBackup");exe[0]=0;append(exe,folder);append(exe,L"\\UrBackupClient.exe");
  U f=GetFileAttributesW(exe);found=f!=0xffffffff&&!(f&16);
 }
}
// UrBackup's windows for paths, components, settings and logs need the access file only administrators can read. As
// UrBackup's own tray does, open them as administrator (Windows asks first) when this account cannot read it.
bool needsAdmin(){
 wchar_t path[380]={};append(path,folder);append(path,L"\\pw_change.txt");
 H f=CreateFileW(path,0x80000000,1,nullptr,3,128,nullptr);if(f==(H)-1)return true;
 CloseHandle(f);return false;
}
void launch(W verb,bool admin=false){
 check();if(!found){MessageBoxW(win,L"UrBackupClient.exe was not found in either standard Program Files folder.",L"St0r",48);return;}
 if(admin&&needsAdmin()){
 if(ShellExecuteW(win,L"runas",exe,verb,folder,1)<=32)note=L"The UrBackup window was not opened.";
 return;
 }
 wchar_t cmd[440]=L"\"";append(cmd,exe);append(cmd,L"\" ");append(cmd,verb);
 alignas(8) U si[26]={104};H pi[3]={};
 if(CreateProcessW(exe,cmd,nullptr,nullptr,0,0,nullptr,folder,si,pi)){CloseHandle(pi[0]);CloseHandle(pi[1]);}
 else MessageBoxW(win,L"Windows could not open the UrBackup dialog. Check the original client.",L"St0r",48);
}
int sc(int a){return (a*scale+500)/1000;}
int X(int a){return dx+sc(a);}int Y(int a){return dy+sc(a);}
U rgb(U c){return (c>>16)|(c&0xff00)|((c&255)<<16);}
void box(int x,int y,int w,int h,int radius,U c,U edge=0){
 H b=CreateSolidBrush(rgb(c)),p=CreatePen(0,1,rgb(edge?edge:c)),ob=SelectObject(dc,b),op=SelectObject(dc,p);
 RoundRect(dc,X(x),Y(y),X(x+w),Y(y+h),sc(2*radius),sc(2*radius));SelectObject(dc,ob);SelectObject(dc,op);DeleteObject(b);DeleteObject(p);
}
void label(int x,int y,int w,int size,W text,U color,int weight=400,bool center=false){
 H f=CreateFontW(-sc(size),0,0,0,weight,0,0,0,1,0,0,5,0,L"Segoe UI"),old=SelectObject(dc,f);
 R r{X(x),Y(y),X(x+w),Y(y+size+10)};SetTextColor(dc,rgb(color));DrawTextW(dc,text,-1,&r,0x8824|(center?1:0));SelectObject(dc,old);DeleteObject(f);
}
bool target(int x,int y,int w,int h,int id){
 targets[count++]={{X(x),Y(y),X(x+w),Y(y+h)},id};return id==hover||id==focus;
}
void button(int x,int y,int w,W name,int id,bool primary=false){
 bool on=target(x,y,w,38,id);box(x,y,w,38,8,primary?(on?0x1d4ed8:0x2563eb):tint,on?blue:0);
 label(x,y+7,w,14,name,primary?0xffffff:blue,600,true);
}
void glyph(int x,int y,W sym,U color){
 H f=CreateFontW(-sc(18),0,0,0,400,0,0,0,1,0,0,5,0,L"Segoe MDL2 Assets"),old=SelectObject(dc,f);
 R r{X(x),Y(y),X(x+24),Y(y+24)};SetTextColor(dc,rgb(color));DrawTextW(dc,sym,-1,&r,37);SelectObject(dc,old);DeleteObject(f);
}
void row(int y,W title,W desc,int id,W icon){
 box(248,y,704,100,12,panel,line);box(268,y+29,42,42,10,tint);glyph(277,y+38,icon,blue);
 label(326,y+19,438,17,title,ink,600);label(326,y+48,466,14,desc,muted);
 if(found)button(812,y+31,118,L"Open",id);else label(795,y+38,145,13,L"Client not found",muted,600,true);
}
W statusText(){return state==4?L"Service running":state==0?L"Service not installed":state==1?L"Service stopped":state==7?L"Service paused":state==-1?L"Status unavailable":L"Service changing state";}
W name(int i){return i==0?L"Overview":i==1?L"Backups":i==2?L"History":i==3?L"Logs":L"Settings";}
// Off unless chosen: UrBackup's own tray program must keep running (it asks before a restore overwrites files), and a
// second icon beside it is confusing.
static bool hiddenPref=false;
static wchar_t prefs[320];
void loadPrefs(){
 if(SHGetFolderPathW(nullptr,28,nullptr,0,prefs)!=0){prefs[0]=0;return;}
 append(prefs,L"\\St0r-Desktop.ini");
 dark=GetPrivateProfileIntW(L"Desktop",L"Dark",0,prefs)==1;
 // The installer's tray option starts the app with Windows for everyone on the computer; each user can still turn it off.
 bool autostart=!RegGetValueW((H)(I)(int)0x80000002,L"Software\\Microsoft\\Windows\\CurrentVersion\\Run",L"St0r Desktop UI",0x10002,nullptr,nullptr,nullptr);
 hiddenPref=GetPrivateProfileIntW(L"Desktop",L"CloseToTray",autostart,prefs)==1;
}
bool remember(W key,bool value){return *prefs&&WritePrivateProfileStringW(L"Desktop",key,value?L"1":L"0",prefs);}

#include "local.h"
#include "shell.h"
#include "pages.h"
void draw(int w,int h){
 count=0;scale=min2(w*1000/980,h*1000/640);if(scale<=0)return;dx=dy=0;
 bg=dark?0x111827:0xf6f8fc;panel=dark?0x1f2937:0xffffff;ink=dark?0xf1f5f9:0x111827;muted=dark?0xb5c1d1:0x53657b;
 blue=dark?0x89b6ff:0x225ad6;tint=dark?0x253d62:0xeaf2ff;line=dark?0x37465b:0xdfe6ef;
 SetBkMode(dc,1);box(0,0,w*1000/scale+4,h*1000/scale+4,0,bg);
 dx=(w-sc(980))/2;dy=(h-sc(640))/2;
 box(0,0,218,640,0,panel,line);if(logo)DrawIconEx(dc,X(18),Y(21),logo,sc(52),sc(52),0,nullptr,3);
 label(78,17,125,29,L"St0r",ink,700);label(79,53,132,11,L"DESKTOP UI",muted,600);
 label(24,111,160,11,L"WORKSPACE",muted,600);
 for(int i=0;i<5;i++){int y=146+i*48;bool hot=target(12,y,194,41,i);U c=i==page?blue:ink;
 if(hot||i==page)box(12,y,194,41,9,i==page?tint:bg,focus==i?blue:0);
 glyph(24,y+8,i==0?L"\uE80F":i==1?L"\uEDA2":i==2?L"\uE777":i==3?L"\uE9D5":L"\uE713",c);label(61,y+8,137,15,name(i),c,600);}
 button(18,420,181,dark?L"Light appearance":L"Dark appearance",5);
 label(24,553,174,14,device,ink,600);label(24,577,180,13,L"Powered by UrBackup",muted);
 label(249,25,400,12,L"ST0R   /   LOCAL CLIENT",muted,600);
 label(248,66,535,32,name(page),ink,700);button(835,70,117,L"Refresh",6);
 content();
}
int hit(I l){int x=short(l),y=short(l>>16);for(int i=0;i<count;i++){R r=targets[i].rect;if(x>=r.x&&x<r.r&&y>=r.y&&y<r.b)return targets[i].action;}return -1;}
// Leaves the opened backup, or goes to another folder of it.
void closeBackup(){opened=openedRemote=0;openedPath[0]=chosen[0]=0;}
void folderUp(){int i=len(openedPath);while(i&&openedPath[i-1]!='/')i--;openedPath[i?i-1:0]=0;chosen[0]=0;append(chosen,openedPath);offset=0;refresh();}
void openRow(int i){
 if(len(openedPath)+len(live->lines[i])+2>1000){note=L"This path is too long to open here. Use St0r's web interface.";return;}
 chosen[0]=0;append(chosen,openedPath);append(chosen,L"/");append(chosen,live->lines[i]);
 if(live->dirs[i]){openedPath[0]=0;append(openedPath,chosen);offset=0;refresh();}
}
bool busy(){return waiting||(job&&command);}
void startRestore(bool copy){
 if(!canRestore())return;
 if(busy()){note=L"Please wait until the last request has been sent.";return;}
 wchar_t text[1700]={};
 if(copy){
 wchar_t t[24]={};Time n;GetLocalTime(&n);number(t,n.y);append(t,n.m<10?L"-0":L"-");number(t,n.m);append(t,n.d<10?L"-0":L"-");number(t,n.d);
 append(t,n.h<10?L" 0":L" ");number(t,n.h);append(t,n.min<10?L"-0":L"-");number(t,n.min);append(t,n.s<10?L"-0":L"-");number(t,n.s);
 if(SHGetFolderPathW(nullptr,5,nullptr,0,copyTarget)!=0||copyTarget[1]!=':'||len(copyTarget)>230){note=L"Your Documents folder cannot be used for this. Restore to the original place, or use St0r's web interface.";return;}
 append(copyTarget,L"\\St0r restore ");append(copyTarget,t);
 append(text,L"Restore a copy of this?\n\n");append(text,chosen+1);append(text,L"\n\nIt goes to a new folder:\n");append(text,copyTarget);append(text,L"\n\nNothing that exists is changed.");
 }else{
 append(text,L"Restore this to where it was?\n\n");append(text,chosen+1);
 append(text,L"\n\nFiles there with the same names are REPLACED by the versions from this backup. Newer changes to them are lost. Other files stay.");
 }
 restoreBackup=opened;restoreFile=lstrcmpW(chosen,openedPath)!=0;restorePath[0]=0;append(restorePath,chosen); // what is asked about, whatever is opened meanwhile
 if(MessageBoxW(win,text,copy?L"Restore a copy":L"Restore to the original place",copy?0x124:0x134)!=6)return;
 if(copy&&!CreateDirectoryW(copyTarget,nullptr)){note=L"The new folder in Documents could not be made.";return;}
 refresh(copy?51:50);
}
// A row of the history: open the backup here, or else in St0r, which asks for an account.
void openJob(int i){
 Job j=(Job)live->ids[i];int local=live->local[i],remote=live->remote[i];
 W title=live->lines[i];bool stored=j==Stored||j==WithErrors,image=remote<0;
 if(stored&&local&&live->link==Ready){closeBackup();opened=local;openedRemote=remote;offset=0;openedTitle[0]=0;append(openedTitle,title);refresh();return;}
 if(!stored||!remote){MessageBoxW(win,local?linkHint(live->link):jobHelp(j),title,j==Broken?48:64);return;}
 if(image){if(MessageBoxW(win,L"This is an image of a whole disk. In St0r you can download it to open it in Windows and copy files out of it. To put the whole disk back, use \"Restore guide\" on this page.\n\nOpen this computer's image backups in St0r?",title,0x44)==6&&!openSt0r(L"?backups=image"))note=L"St0r's address could not be opened.";return;}
 if(MessageBoxW(win,live->link==Ready?L"This Windows account cannot open this backup here, usually because it was made before UrBackup was installed again. You can open it in St0r, which asks for an account.\n\nOpen this backup in St0r?":L"Backups can be opened here once the server is connected. You can also open it in St0r, which asks for an account.\n\nOpen this backup in St0r?",title,0x44)==6&&!openSt0r(L"/browse?backup=",remote))note=L"St0r's address could not be opened.";
}
void click(int id){
 if(id<0)return;
 note=nullptr;
 if(id==35)id=1;
 if(id==36)id=3;
 if(id==37)id=4;
 if(id<5){page=id;offset=selectedLog=0;focus=-1;closeBackup();refresh();}
 else if(id==5){dark=!dark;if(!remember(L"Dark",dark))note=L"Appearance changed for this session only."; }
 else if(id==6){historyNow=true;refresh();}
 else if(id>=12&&id<=17&&live->ok&&permitted(live->caps,id)){
 if(id==17){if(live->caps&4096)launch(L"access \"\"");}
 else launch(id==12?L"paths":id==13?L"selectWindowsComponents":id==14?L"restoreWindowsComponents":id==15?L"settings":L"info",id<=15);
 }
 else if(id==18)launch(L"logs",true);
 else if(id>=20&&id<=25&&live->ok&&permitted(live->caps,id)){
 if(busy())note=L"Please wait until the last request has been sent.";
 else if(MessageBoxW(win,id<24?L"Send this backup request to UrBackup now?":id==24?L"Pause the current operation?":L"Resume the current operation?",title(id),0x124)==6)refresh(id);}
 // id 30 ("Install here") is not offered until the program is signed; see desktop/README.md.
 else if(id==31){selectedLog=offset=0;refresh();}
 else if(id==32||id==33){int step=rowsShown();if(id==32&&offset>=step)offset-=step;else if(id==33&&offset+step<live->rows)offset+=step;}
 else if(id==38){closeBackup();offset=0;refresh();}
 else if(id==39&&browsing())folderUp();
 else if((id==50||id==51)&&browsing())startRestore(id==51);
 else if(id==62&&browsing()&&openedRemote){if(!openSt0r(L"/browse?backup=",openedRemote))note=L"St0r's address could not be opened.";}
 else if(id==61){if(!openSt0r(nullptr))note=L"Open St0r's web interface and choose Bare Metal Restore.";}
 else if(id==34){hiddenPref=!hiddenPref;if(!remember(L"CloseToTray",hiddenPref))note=L"Tray preference changed for this session only.";notify(); }
 else if(id>=40&&id<48&&live->kind==page&&live->logid==selectedLog&&offset+id-40<live->rows){
 int index=offset+id-40;
 if(page==3&&!selectedLog){selectedLog=live->ids[index];offset=0;refresh();}
 else if(browsing()){if(live->browse==opened&&!lstrcmpW(live->path,openedPath))openRow(index);}
 else if(page==2){if(!live->browse)openJob(index);}
 else MessageBoxW(win,live->lines[index],page==3?L"St0r | Log":L"St0r | Backup path",64);}
 repaint();
}
I proc(H hwnd,U msg,I key,I arg){
 if(restart&&msg==restart){tray=false;notify();return 0;}
 switch(msg){
 case 0x8002:reveal();return 0;
 case 0x8001:if(arg==0x202)reveal();else if(arg==0x205)popup();return 0;
 case 16:if(tray&&hiddenPref){hidden=true;ShowWindow(hwnd,0);}else DestroyWindow(hwnd);return 0;
 case 2:if(tray)Shell_NotifyIconW(2,&ni);PostQuitMessage(0);return 0;
 case 20:return 1;
 case 5:InvalidateRect(hwnd,nullptr,0);return 0;
 case 15:{
 alignas(8) char ps[96];H out=BeginPaint(hwnd,ps);R r;GetClientRect(hwnd,&r);
 if(r.r>0&&r.b>0){dc=CreateCompatibleDC(out);H bitmap=CreateCompatibleBitmap(out,r.r,r.b),org=SelectObject(dc,bitmap);
 draw(r.r,r.b);BitBlt(out,0,0,r.r,r.b,dc,0,0,0xcc0020);SelectObject(dc,org);DeleteObject(bitmap);DeleteDC(dc);}
 EndPaint(hwnd,ps);return 0;}
 case 0x113:if(key==1)refresh();else complete();return 0;
 case 0x200:{int id=hit(arg);if(hover!=id){hover=id;InvalidateRect(hwnd,nullptr,0);}SetCursor(id>=0?hand:arrow);return 0;}
 case 0x202:focus=-1;click(hit(arg));return 0;
 case 0x100:
 if(key==27)PostMessageW(hwnd,16,0,0);
 else if(key==116)click(6);
 else if(key==9&&count){int i=0;while(i<count&&targets[i].action!=focus)++i;focus=targets[i==count?0:(i+1)%count].action;InvalidateRect(hwnd,nullptr,0);}
 else if(key==13||key==32){for(int i=0;i<count;++i)if(targets[i].action==focus){click(focus);break;}}
 return 0;
 }
 return DefWindowProcW(hwnd,msg,key,arg);
}
// Not protected itself: it changes the guard, so its own frame would no longer match.
extern "C" __attribute__((no_stack_protector)) void start(){
 {unsigned long long g=0;if(!SystemFunction036(&g,sizeof g)||!g)g=__builtin_ia32_rdtsc()^(unsigned long long)&g^0x9e3779b97f4a7c15ULL;
 g&=~0xffULL;__stack_chk_guard=g;} // low byte 0 so a string copy cannot reproduce the guard
 SetProcessDPIAware();loadPrefs();H inst=GetModuleHandleW(nullptr);U n=256;if(!GetComputerNameW(device,&n))append(device,L"Local device");
 arrow=LoadCursorW(nullptr,(W)32512);hand=LoadCursorW(nullptr,(W)32649);
 logo=CreateIconFromResourceEx(stor_logo_png,sizeof stor_logo_png,1,0x30000,64,64,0);
 WC wc{3,proc,0,0,inst,logo,arrow,nullptr,nullptr,L"St0rDesktopUI"};
 // "/tray" (the installer's start-with-Windows option): start with only the tray icon, unless this user turned that off.
 W args=GetCommandLineW();int n0=len(args);bool quiet=n0>6&&!lstrcmpiW(args+n0-6,L" /tray");
 H old=FindWindowW(wc.name,nullptr);if(old){if(!quiet)PostMessageW(old,0x8002,0,0);ExitProcess(0);}
 if(quiet&&!hiddenPref)ExitProcess(0);
 if(!RegisterClassW(&wc))ExitProcess(1);
 R area{0,0,GetSystemMetrics(0),GetSystemMetrics(1)};SystemParametersInfoW(48,0,&area,0);
 int w=area.r-area.x,h=area.b-area.y;int z=min2(1150,min2((w-40)*1000/980,(h-70)*1000/640));R rect{0,0,980*z/1000,640*z/1000};
 U style=0xca0000;AdjustWindowRect(&rect,style,0);int width=rect.r-rect.x,height=rect.b-rect.y;check();
 win=CreateWindowExW(0,wc.name,L"St0r Desktop UI",quiet?style:style|0x10000000,area.x+(w-width)/2,area.y+(h-height)/2,width,height,nullptr,nullptr,inst,nullptr);
 if(!win)ExitProcess(2);
 hidden=quiet;
 alignas(8) static unsigned char wsa[512];network=WSAStartup(514,wsa)==0;
 restart=RegisterWindowMessageW(L"TaskbarCreated");notify();refresh();
 SetTimer(win,1,15000,nullptr);SetTimer(win,2,160,nullptr);
 alignas(8) char message[64];while(GetMessageW(message,nullptr,0,0)>0){TranslateMessage(message);DispatchMessageW(message);}ExitProcess(0);
}
