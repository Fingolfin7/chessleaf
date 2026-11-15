"""Run once in authenticated AWS CloudShell; creates only Chessleaf resources.

The generated credentials file is private and must never enter source control.
"""
import json
import os
from pathlib import Path

import boto3

REGION = "eu-north-1"
account = boto3.client("sts").get_caller_identity()["Account"]
bucket = f"chessleaf-library-{account}"
username = "chessleaf-render"
s3 = boto3.client("s3", region_name=REGION)
iam = boto3.client("iam")
try:
    s3.create_bucket(Bucket=bucket, CreateBucketConfiguration={"LocationConstraint": REGION}, ObjectOwnership="BucketOwnerEnforced")
except s3.exceptions.BucketAlreadyOwnedByYou:
    pass
s3.put_public_access_block(Bucket=bucket, PublicAccessBlockConfiguration={key: True for key in ("BlockPublicAcls", "IgnorePublicAcls", "BlockPublicPolicy", "RestrictPublicBuckets")})
s3.put_bucket_encryption(Bucket=bucket, ServerSideEncryptionConfiguration={"Rules": [{"ApplyServerSideEncryptionByDefault": {"SSEAlgorithm": "AES256"}}]})
s3.put_bucket_versioning(Bucket=bucket, VersioningConfiguration={"Status": "Enabled"})
s3.put_bucket_lifecycle_configuration(Bucket=bucket, LifecycleConfiguration={"Rules": [{"ID": "bounded-history", "Status": "Enabled", "Filter": {"Prefix": ""}, "NoncurrentVersionExpiration": {"NoncurrentDays": 30}, "AbortIncompleteMultipartUpload": {"DaysAfterInitiation": 1}}]})
s3.put_bucket_policy(Bucket=bucket, Policy=json.dumps({"Version": "2012-10-17", "Statement": [{"Sid": "RequireTLS", "Effect": "Deny", "Principal": "*", "Action": "s3:*", "Resource": [f"arn:aws:s3:::{bucket}", f"arn:aws:s3:::{bucket}/*"], "Condition": {"Bool": {"aws:SecureTransport": "false"}}}]}))
try:
    iam.create_user(UserName=username, Tags=[{"Key": "app", "Value": "chessleaf"}])
except iam.exceptions.EntityAlreadyExistsException:
    pass
policy = {"Version": "2012-10-17", "Statement": [
    {"Effect": "Allow", "Action": ["s3:ListBucket"], "Resource": f"arn:aws:s3:::{bucket}"},
    {"Effect": "Allow", "Action": ["s3:GetObject", "s3:PutObject", "s3:AbortMultipartUpload", "s3:ListMultipartUploadParts"], "Resource": f"arn:aws:s3:::{bucket}/*"},
]}
iam.put_user_policy(UserName=username, PolicyName="ChessleafPrivateLibrary", PolicyDocument=json.dumps(policy))
destination = Path.home() / "chessleaf-storage.json"
if iam.list_access_keys(UserName=username)["AccessKeyMetadata"]:
    raise SystemExit("A Chessleaf key already exists; reuse its securely saved credentials instead of making another.")
key = iam.create_access_key(UserName=username)["AccessKey"]
with os.fdopen(os.open(destination, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as stream:
    json.dump({"AWS_STORAGE_BUCKET_NAME": bucket, "AWS_S3_REGION_NAME": REGION, "AWS_ACCESS_KEY_ID": key["AccessKeyId"], "AWS_SECRET_ACCESS_KEY": key["SecretAccessKey"]}, stream)
print(f"Ready: {bucket}; public access blocked; encryption and versioning enabled.")
print(f"Download {destination} using CloudShell Actions > Download file. Do not display or commit it.")
