output "public_ip" {
  description = "Point both domain names here"
  value       = oci_core_public_ip.main.ip_address
}

output "private_ip" {
  value = oci_core_instance.main.private_ip
}

output "bastion_id" {
  value = oci_bastion_bastion.main.id
}

output "backup_repository" {
  description = "BACKUP_REPOSITORY in .secrets/production.env"
  value       = "s3:https://${data.oci_objectstorage_namespace.main.namespace}.compat.objectstorage.${var.region}.oraclecloud.com/${oci_objectstorage_bucket.backup.name}"
}
