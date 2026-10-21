/* Presentation-only playback adapter. Game rules remain in the unchanged game.js. */
(function(){
    'use strict';
    const game=window.app,loop=game.gameLoop,start=game.startLevel,menu=game.renderMenu,schedule=game.scheduleFrame;
    let session=null,suppressSchedule=false,selectedSpeed=4,machineMode=false;
    const modeKey='bobby3_machine_mode';
    try{machineMode=localStorage.getItem(modeKey)==='1';}catch{}
    const getPlayerRecord=SaveManager.get,submitPlayerRecord=SaveManager.submit;
    SaveManager.get=function(...args){return machineMode?null:getPlayerRecord.apply(this,args);};
    SaveManager.submit=function(...args){
        if(!machineMode&&!session&&game.state.gameMode==='PLAY')return submitPlayerRecord.apply(this,args);
    };
    function paintMode(){
        const toggle=document.getElementById('machine-mode');if(toggle)toggle.checked=machineMode;
        const bar=document.getElementById('record-mode-bar');if(bar)bar.classList.toggle('machine-mode',machineMode);
        const label=document.getElementById('record-mode-description');
        if(label)label.textContent=machineMode?'机器模式 · 仅展示内置路线，不记录玩家成绩':'玩家模式 · 记录你的通关成绩';
        const saves=document.getElementById('player-save-controls');if(saves)saves.classList.toggle('hidden',machineMode);
        const demo=document.getElementById('btn-machine-demo');if(demo)demo.classList.toggle('hidden',!machineMode);
    }
    function setMachineMode(enabled){
        const changed=machineMode!==Boolean(enabled);machineMode=Boolean(enabled);
        try{localStorage.setItem(modeKey,machineMode?'1':'0');}catch{}
        paintMode();
        // Changing source ends the current run so an assisted run can never become a player record.
        if(changed)game.showMenu();
        return machineMode;
    }
    const speedKey='bobby3_playback_speed';
    try{const saved=Number(localStorage.getItem(speedKey));if([1,2,4].includes(saved))selectedSpeed=saved;}catch{}
    function setSpeed(speed){
        if(![1,2,4].includes(speed))throw Error('Playback speed must be 1, 2 or 4');
        selectedSpeed=speed;game.state.timeScale=speed;
        const button=document.getElementById('btn-speed');if(button)button.innerText='x'+speed;
        try{localStorage.setItem(speedKey,String(speed));}catch{}
    }
    setSpeed(selectedSpeed);
    game.toggleSpeed=function(){setSpeed(selectedSpeed===1?2:selectedSpeed===2?4:1);};
    const held=direction=>{
        const k=game.inputKeys;k.up=direction==='u';k.right=direction==='r';k.down=direction==='d';k.left=direction==='l';
    };
    const controls=disabled=>{
        for(const id of ['btn-up','btn-right','btn-down','btn-left']){
            const button=document.getElementById(id);if(button)button.disabled=disabled;
        }
    };
    function status(){
        return session?{level:session.level,status:session.status,consumedTokens:session.position,
            totalTokens:session.tokens.length,ticks:session.ticks,collected:game.state.starsCollected,
            total:game.state.starsTotal,manualClock:session.manualClock,speed:selectedSpeed}:{status:'idle',speed:selectedSpeed};
    }
    function paintStatus(){
        const node=document.getElementById('demo-status');if(!node)return;
        node.textContent=!session?'':session.status==='won'?'通关演示完成':
            session.status==='running'?`通关演示 ${session.position}/${session.tokens.length}`:'演示未通过';
    }
    function stop(){session=null;held(null);controls(false);paintStatus();game.lastFrameTime=performance.now();}
    game.startLevel=function(...args){
        if(machineMode)return play(args[0]);
        stop();const result=start.apply(this,args);setSpeed(selectedSpeed);return result;
    };
    game.showMenu=(function(original){return function(...args){stop();return original.apply(this,args);};})(game.showMenu);
    game.scheduleFrame=function(){if(!suppressSchedule)schedule.call(this);};
    function advance(){
        if(!session||session.status!=='running'||game.state.isPaused)return;
        const current=session,s=game.state;
        if(!s.animation.isActive&&!s.actionQueue.length&&!game.leafIsCarryingBobby()){
            held(null);current.steer=null;
            if(current.waitTicks)current.waitTicks--;
            else if(current.position<current.tokens.length){
                const token=current.tokens[current.position++];
                if(token==='.')current.waitTicks=31;
                else{const c=token[0];current.steer=token[1]?.toLowerCase()??null;held(current.steer);
                    game.queueMove(c==='l'?-1:c==='r'?1:0,c==='u'?-1:c==='d'?1:0);}
            }
        }else if(current.steer)held(current.steer);
        // The verified replay uses the fixed 16 ms lattice, independent of display refresh rate.
        const speed=s.timeScale;s.timeScale=1;suppressSchedule=true;
        try{loop.call(game,++current.ticks*16);}finally{suppressSchedule=false;s.timeScale=speed;}
        s.gameTime=current.ticks*16;
        if(s.gameMode==='WON'){
            current.status=current.position===current.tokens.length&&s.starsCollected===s.starsTotal?'won':'failed';
        }else if(s.gameMode==='DEAD')current.status='failed';
        else if(current.position===current.tokens.length&&!current.waitTicks&&!s.animation.isActive&&
            !s.actionQueue.length&&!game.leafIsCarryingBobby())current.status='failed';
        if(current.ticks>(current.tokens.length+1)*4096)current.status='failed';
        if(current.status!=='running'){held(null);controls(false);game.lastFrameTime=performance.now();}
        paintStatus();
    }
    game.gameLoop=function(timestamp){
        if(!session||session.status!=='running')return loop.call(this,timestamp);
        const current=session;
        if(current.lastReal===null)current.lastReal=timestamp;
        const elapsed=Math.max(0,timestamp-current.lastReal);current.lastReal=timestamp;
        if(!current.manualClock&&!this.state.isPaused)current.accumulator+=Math.min(elapsed,100)*this.state.timeScale;
        while(current.accumulator>=16&&current.status==='running'&&!this.state.isPaused){
            current.accumulator-=16;advance();
        }
        this.render();this.updateHUD();paintStatus();schedule.call(this);
    };
    function play(id,options={}){
        const sequence=VERIFIED_SOLUTIONS[id];if(typeof sequence!=='string')throw Error('No verified route for '+id);
        const tokens=sequence.match(/[urdl][URDL]?|\./g)??[];
        if(tokens.join('')!==sequence)throw Error('Invalid route '+id);
        const speed=options.speed??selectedSpeed;
        if(![1,2,4].includes(speed))throw Error('Playback speed must be 1, 2 or 4');
        if(!machineMode)setMachineMode(true);
        stop();start.call(game,id,'REPLAY');setSpeed(speed);game.lastFrameTime=0;
        session={level:id,tokens,position:0,ticks:0,waitTicks:0,steer:null,status:'running',
            accumulator:0,lastReal:null,manualClock:options.manualClock===true};
        controls(true);paintStatus();return status();
    }
    game.renderMenu=function(){
        menu.call(this);
        paintMode();
        if(!machineMode)return;
        const cards=document.querySelectorAll('#level-grid .lvl-card'),ids=this.getLevelIds();
        cards.forEach((card,index)=>{
            const id=ids[index];if(!VERIFIED_SOLUTIONS[id])return;
            card.classList.add('machine-route');card.onclick=()=>play(id);
            const info=document.createElement('div');info.className='machine-route-info';
            info.textContent='已验证 · '+(VERIFIED_SOLUTIONS[id].match(/[urdl][URDL]?|\./g)??[]).length+' 次输入';
            card.appendChild(info);
            const button=document.createElement('button');button.className='verified-demo';
            button.type='button';button.textContent='▶ 机器演示';button.dataset.level=id;
            button.onclick=event=>{event.stopPropagation();play(id);};card.appendChild(button);
        });
    };
    window.addEventListener('keydown',event=>{
        if(session?.status==='running'&&['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','w','a','s','d','W','A','S','D'].includes(event.key)){
            event.preventDefault();event.stopImmediatePropagation();
        }
    },true);
    window.BobbyRecording={play,stop,setSpeed,setMachineMode,isMachineMode:()=>machineMode,getStatus:status,stepFrames(count=1){
        if(!session?.manualClock)throw Error('Manual clock is required');
        if(!Number.isInteger(count)||count<1||count>30000)throw Error('Invalid frame count');
        for(let i=0;i<count&&session.status==='running';i++)advance();return status();
    }};
    paintMode();
})();
