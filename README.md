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

if you want to clone it and run your own database here is the envo setup example 

DB_HOST=gateway01.your-region.prod.aws.tidbcloud.com
DB_PORT=4000
DB_USER=yourprefix.root
DB_PASSWORD=your_password
DB_NAME=hospital_db
SECRET_KEY=change-this-to-a-long-random-text



