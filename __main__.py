import hashlib
import json
import os
import shutil
import sys
import tempfile
import zipfile
from pathlib import Path

archive=Path(sys.argv[0]).resolve()
with zipfile.ZipFile(archive) as z, tempfile.TemporaryDirectory() as temp:
    root=Path(temp)
    z.extractall(root)
    if '--kettle-test' in sys.argv or '--kettle-live' in sys.argv:
        import subprocess
        args=[sys.executable,str(root/'examples/kettle/check.py')]
        if '--kettle-live' in sys.argv:args.append('--live')
        raise SystemExit(subprocess.call(args))
    elif '--skills-test' in sys.argv or '--compare-live' in sys.argv:
        import contextlib
        from datetime import datetime
        sys.path.insert(0,str(root))
        from skills_check import main
        report=archive.parent/('款款-能力核验-'+datetime.now().strftime('%Y%m%d-%H%M%S')+'.txt')
        print('测试结果将保存到',report,flush=True)
        with report.open('w',encoding='utf8') as stream:
            class Output:
                def write(self,text):
                    sys.__stdout__.write(text);stream.write(text)
                def flush(self):
                    sys.__stdout__.flush();stream.flush()
            with contextlib.redirect_stdout(Output()):
                try:main(root,'--compare-live' in sys.argv)
                except Exception as exc:
                    print('测试失败：',str(exc))
                    raise
    elif '--blind-test' in sys.argv or '--self-test' in sys.argv:
        sys.path.insert(0,str(root))
        from probe import main
        main(archive,root,'--self-test' in sys.argv)
    else:
        args=[arg for arg in sys.argv[1:] if arg not in ('--start','--live','--no-browser')]
        project=Path(args[0]) if args else Path.home()/'Downloads/kuankuan-agent-live'
        if project.exists() and any(project.iterdir()) and not ((project/'app.py').is_file() and (project/'static/ui.js').is_file()):
            sys.exit('该目录已有其他文件，请指定一个空目录或原款款项目目录。')
        project.mkdir(parents=True,exist_ok=True)
        changes=[]
        for name in json.loads((root/'manifest.json').read_text()):
            source=root/'runtime'/name
            target=project/name
            if target.is_file() and target.read_bytes()==source.read_bytes():continue
            changes.append((source,target))
        if changes:
            backup=Path(tempfile.mkdtemp(prefix='备份-核对修订-',dir=project))
            changed=[]
            try:
                for source,target in changes:
                    target.parent.mkdir(parents=True,exist_ok=True)
                    if target.exists():
                        saved=backup/target.relative_to(project);saved.parent.mkdir(parents=True,exist_ok=True);shutil.copy2(target,saved)
                    with tempfile.NamedTemporaryFile(dir=target.parent,delete=False) as f:
                        f.write(source.read_bytes())
                    os.replace(f.name,target);changed.append(target)
            except Exception:
                for target in reversed(changed):
                    saved=backup/target.relative_to(project)
                    if saved.exists():shutil.copy2(saved,target)
                    else:target.unlink()
                raise
        print('款款项目已就绪。',flush=True)

        if '--start' in sys.argv:
            import subprocess
            raise SystemExit(subprocess.call([sys.executable,str(project.resolve()/'app.py'),*[a for a in sys.argv if a in ('--no-browser','--live')]]))
