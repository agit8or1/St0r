struct Notify{U size;H hwnd;U id,flags,message;H icon;wchar_t tip[128];U rest[170];};
static_assert(sizeof(Notify)==976);
static Notify ni;
static U restart;
static bool tray,hidden;
static bool queued;
static int waiting; // an action confirmed while a check was running: it runs next, never twice
// The tray icon is there only while closing the window keeps the program running.
void notify(){
 if(!hiddenPref){if(tray)Shell_NotifyIconW(2,&ni);tray=false;return;}
 ni.size=sizeof ni;ni.hwnd=win;ni.id=1;ni.flags=7;ni.message=0x8001;ni.icon=logo;ni.tip[0]=0;
 append(ni.tip,L"St0r  |  ");append(ni.tip,!live->ok?L"Status unavailable":live->active?L"Active operation":L"Idle");
 if(live->ok&&live->active&&live->percent>=0&&live->percent<=100){append(ni.tip,L"  ");number(ni.tip,live->percent);append(ni.tip,L"%");}
 if(logo){if(!tray||!Shell_NotifyIconW(1,&ni))tray=Shell_NotifyIconW(0,&ni)!=0;}
 if(!tray&&hidden){ShowWindow(win,5);hidden=false;}
}
void refresh(int action=0){
 if(job){if(action)waiting=action;else queued=true;return;}
 check();if(!found||state!=4||!network){if(action)note=L"Not done: the UrBackup service is not running.";clear(live,sizeof(Data));live->caps=-1;live->error=L"Check your client installation and local service.";notify();return;}
 base[0]=0;append(base,folder);command=action;requestedPage=page;requestedLog=selectedLog;requestedOpened=page==2?opened:0;requestedPath[0]=0;append(requestedPath,openedPath);
 job=CreateThread(nullptr,0,worker,nullptr,0,nullptr);
 if(!job)note=L"Could not start the status check.";
}
void complete(){
 if(!job||WaitForSingleObject(job,0)!=0)return;
 CloseHandle(job);job=nullptr;
 auto tmp=live;live=pending;pending=tmp;
 if(live->result)note=live->result;else if(command)note=L"Could not verify status. No action sent.";
 if(offset>=live->rows)offset=0;
 SetTimer(win,1,live->ok&&live->source==Asking?2000:live->active||restoring?2000:live->ok&&live->link!=Ready?5000:15000,nullptr); // follow a running backup or a new connection more closely
 notify();InvalidateRect(win,nullptr,0);
 if(waiting||queued||command){int next=waiting;waiting=0;queued=false;refresh(next);}
}
struct CopyOp{H owner;U type;W from,to;unsigned short flags;int aborted;H maps;W title;};
static_assert(sizeof(CopyOp)==56);
static wchar_t myfile[1024],dest[400];
void install(){
 check();if(!found)return;
 U n=GetModuleFileNameW(nullptr,myfile,1022);if(!n||n>=1022)return;
 myfile[n+1]=0;
 W leaf=myfile;for(U i=0;i<n;++i)if(myfile[i]=='\\')leaf=myfile+i+1;
 if(lstrcmpiW(leaf,L"St0r-Desktop.exe")){MessageBoxW(win,L"Use the original filename St0r-Desktop.exe to install.",L"St0r",48);return;}
 clear(dest,sizeof dest);append(dest,folder);append(dest,L"\\St0r-Desktop.exe");
 if(!lstrcmpiW(myfile,dest)){MessageBoxW(win,L"You are running the installed copy.",L"St0r",64);return;}
 if(GetFileAttributesW(dest)!=0xffffffff){MessageBoxW(win,L"St0r-Desktop.exe already exists. No files were replaced.",L"St0r",64);return;}
 if(MessageBoxW(win,L"Copy St0r-Desktop.exe to the detected UrBackup folder? Windows may ask for permission. No startup or service settings will change.",L"Install St0r Desktop UI",0x124)!=6)return;
 wchar_t directory[340]={};append(directory,folder);
 CopyOp op{win,2,myfile,directory,0,0,nullptr,nullptr};
 if(SHFileOperationW(&op)||op.aborted||GetFileAttributesW(dest)==0xffffffff){MessageBoxW(win,L"Copy cancelled or unsuccessful.",L"St0r",48);return;}
 MessageBoxW(win,L"Installed. Close this window, then open St0r-Desktop.exe in the folder that opens.",L"St0r",64);
 ShellExecuteW(win,L"open",folder,nullptr,nullptr,1);
}
void repaint(){InvalidateRect(win,nullptr,0);}
void reveal(){ShowWindow(win,9);SetForegroundWindow(win);hidden=false;}
void click(int);
void popup(){
 H m=CreatePopupMenu();if(!m)return;
 for(int i=0;i<5;i++)AppendMenuW(m,0,100+i,name(i));
 AppendMenuW(m,0x800,0,nullptr);
 if(live->ok)for(int i=20;i<=(live->active?25:23);i++)if(permitted(live->caps,i))AppendMenuW(m,job?1:0,100+i,title(i));
 AppendMenuW(m,0,106,L"Refresh");AppendMenuW(m,0x800,0,nullptr);AppendMenuW(m,0,199,L"Exit St0r");
 int pt[2]={};GetCursorPos(pt);SetForegroundWindow(win);int id=TrackPopupMenu(m,0x102,pt[0],pt[1],0,win,nullptr);DestroyMenu(m);PostMessageW(win,0,0,0);
 if(id==199)DestroyWindow(win);else if(id>=100){reveal();click(id-100);}
}
