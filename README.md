# Hospital management system
Dear Sir,
if you want to run it locally,
download the file from github and open the repo in terminl. then
1. pip install -r requirements.txt
2. `source /home/tank/Downloads/hospital_website/venv/bin/activate
python -c "import app; c=app.db().cursor(); c.execute('SELECT COUNT(*) AS n FROM departments'); print(c.fetchall())"

3. uvicorn app:app
and open 
http://127.0.0.1:8000


